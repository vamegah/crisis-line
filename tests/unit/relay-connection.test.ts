import { describe, expect, it, vi } from 'vitest';
import { EMERGENCY_MESSAGE, STOP_MESSAGE } from '../../src/safety/notices.js';
import { RelayConnection, placeholderResponder, type RelayTransport } from '../../src/simulation/relay-connection.js';
import { ScenarioService } from '../../src/simulation/scenario-service.js';
import { SessionService } from '../../src/simulation/session-service.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import {
  DEMO_SCENARIO,
  FakeClock,
  FakeTimers,
  LogSink,
  makeLogger,
  makeRegistry,
  sequentialIds,
  testCallSid,
} from '../helpers.js';

const T = { tenantId: 'tenant-a' };

class FakeTransport implements RelayTransport {
  readonly sent: Record<string, unknown>[] = [];
  closed: { code: number; reason: string } | undefined;
  send(serialized: string): void {
    this.sent.push(JSON.parse(serialized) as Record<string, unknown>);
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
}

async function setup() {
  const repo = new InMemorySessionRepository();
  const sink = new LogSink();
  const logger = makeLogger(sink);
  const clock = new FakeClock();
  const timers = new FakeTimers();
  const sessions = new SessionService({
    repo,
    clock,
    newId: sequentialIds(),
    timers,
    logger,
    reconnectGraceMs: 1000,
    defaultScenario: DEMO_SCENARIO,
  });
  const scenarios = new ScenarioService({ registry: makeRegistry(), events: repo, clock, logger });
  const session = await sessions.registerCall(T, testCallSid(1));
  const transport = new FakeTransport();
  const responder = {
    respond: vi.fn((input: { sessionId: string; voicePrompt: string }) => placeholderResponder.respond(input)),
  };
  const conn = new RelayConnection({
    tenant: T,
    sessions,
    scenarios,
    responder,
    transport,
    logger,
    timers,
    applicationReconnect: true,
    safetyEndDelayMs: 5000,
  });
  const setupMsg = JSON.stringify({
    type: 'setup',
    sessionId: 'VX1',
    callSid: testCallSid(1),
    customParameters: { correlationId: session.correlationId },
  });
  const prompt = (voicePrompt: string) => JSON.stringify({ type: 'prompt', voicePrompt, last: true });
  return { repo, sink, sessions, scenarios, session, transport, conn, setupMsg, timers, responder, prompt };
}

describe('RelayConnection (P1.9, AC1.3, AC1.6)', () => {
  it('replies to a completed caller turn with one text message marked last', async () => {
    const { conn, transport, setupMsg, prompt } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    expect(transport.sent).toEqual([
      { type: 'text', token: 'I heard you say: Hello. The character simulation is not connected yet.', last: true },
    ]);
  });

  it('ignores partial prompts', async () => {
    const { conn, transport, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: 'Hel', last: false }));
    expect(transport.sent).toEqual([]);
  });

  it('asks the caller to repeat an empty prompt', async () => {
    const { conn, transport, setupMsg, prompt } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('  '));
    expect(transport.sent[0]?.token).toMatch(/did not catch that/);
  });

  it('ignores messages before setup, invalid JSON and unknown types', async () => {
    const { conn, transport, prompt } = await setup();
    await conn.handleRaw(prompt('Hello'));
    await conn.handleRaw('{oops');
    await conn.handleRaw(JSON.stringify({ type: 'mystery' }));
    expect(transport.sent).toEqual([]);
  });

  it('does not log caller speech', async () => {
    const { conn, sink, setupMsg, prompt } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('secret words here'));
    expect(sink.text).not.toContain('secret words here');
  });

  it('closes the connection when setup arrives for an ended session', async () => {
    const { conn, transport, sessions, session, setupMsg } = await setup();
    await sessions.end(T, session.id, 'test');
    await conn.handleRaw(setupMsg);
    expect(transport.closed?.code).toBe(1000);
  });

  it('endSession sends a valid end message and ends the session', async () => {
    const { conn, transport, repo, session, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.endSession('trainee_finished');
    expect(transport.sent.at(-1)).toEqual({ type: 'end' });
    expect((await repo.findById(T, session.id))?.endReason).toBe('trainee_finished');
  });

  it('marks the session disconnected on an abnormal close when reconnect is enabled', async () => {
    const { conn, repo, session, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.onClose(1006);
    expect((await repo.findById(T, session.id))?.status).toBe('DISCONNECTED');
  });

  it('ends the session on a normal close', async () => {
    const { conn, repo, session, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.onClose(1000);
    expect((await repo.findById(T, session.id))?.status).toBe('ENDED');
  });
});

describe('scenario recording per turn (P2.2, AC3.5)', () => {
  it('records a trainee turn and an npc turn for each caller turn', async () => {
    const { conn, setupMsg, prompt, scenarios, session } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello, who am I speaking with?'));
    const { state } = await scenarios.load(T, session);
    expect(state.traineeTurns).toBe(1);
    expect(state.npcTurns).toBe(1);
    // The first trainee turn moves the scenario out of the introduction stage.
    expect(state.stage).toBe('initial-contact');
  });
});

describe('safety checks in the turn pipeline (P2.8, AC2.2, AC2.3)', () => {
  it('a stop phrase ends the scenario within one turn, without calling the responder', async () => {
    const { conn, transport, setupMsg, prompt, repo, session, timers, responder } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Okay, stop simulation please.'));
    expect(transport.sent).toEqual([{ type: 'text', token: STOP_MESSAGE, last: true, interruptible: false }]);
    expect(responder.respond).not.toHaveBeenCalled();
    expect((await repo.findById(T, session.id))?.status).toBe('STOPPED_BY_TRAINEE');
    timers.runAll();
    await new Promise((r) => setTimeout(r, 0));
    expect(transport.sent.at(-1)).toEqual({ type: 'end' });
  });

  it('an emergency indicator stops the fiction, gives real-world guidance, and never resumes', async () => {
    const { conn, transport, setupMsg, prompt, repo, session, responder, scenarios } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt("Wait, this isn't a simulation, someone is hurting me"));
    expect(transport.sent[0]).toEqual({ type: 'text', token: EMERGENCY_MESSAGE, last: true, interruptible: false });
    expect(responder.respond).not.toHaveBeenCalled();
    const stopped = await repo.findById(T, session.id);
    expect(stopped?.status).toBe('SAFETY_STOPPED');
    expect(stopped?.endReason).toBe('emergency_indicator');
    // No scenario event was recorded for the emergency turn.
    expect((await scenarios.load(T, session)).state.traineeTurns).toBe(0);

    await conn.handleRaw(prompt('Hello again?'));
    expect(transport.sent[1]).toEqual({ type: 'text', token: EMERGENCY_MESSAGE, last: true, interruptible: false });
    expect(responder.respond).not.toHaveBeenCalled();
  });

  it('cancels the pending end when the socket closes first', async () => {
    const { conn, setupMsg, prompt, timers } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('end the simulation'));
    expect(timers.pending.size).toBe(1);
    await conn.onClose(1000);
    expect(timers.pending.size).toBe(0);
  });
});
