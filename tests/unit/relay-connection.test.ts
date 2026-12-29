import { describe, expect, it } from 'vitest';
import { ConversationMemory } from '../../src/memory/conversation.js';
import { EMERGENCY_MESSAGE, STOP_MESSAGE } from '../../src/safety/notices.js';
import { DialogueService } from '../../src/simulation/dialogue-service.js';
import { RelayConnection, type RelayTransport } from '../../src/simulation/relay-connection.js';
import { ScenarioService } from '../../src/simulation/scenario-service.js';
import { SessionService } from '../../src/simulation/session-service.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import {
  DEMO_SCENARIO,
  FakeClock,
  FakeDialogueModel,
  FakeTimers,
  LogSink,
  makeLogger,
  makePersonas,
  makeRegistry,
  persona,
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

async function setup(opts: { silenceTimeoutMs?: number; silenceMaxPrompts?: number } = {}) {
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
  const model = new FakeDialogueModel();
  const memory = new ConversationMemory();
  const dialogue = new DialogueService({
    scenarios,
    personas: makePersonas(),
    model,
    memory,
    logger,
    modelTimeoutMs: 1000,
    maxConsecutiveFailures: 3,
  });
  const session = await sessions.registerCall(T, testCallSid(1));
  const transport = new FakeTransport();
  const conn = new RelayConnection({
    tenant: T,
    sessions,
    dialogue,
    transport,
    logger,
    timers,
    applicationReconnect: true,
    safetyEndDelayMs: 5000,
    silenceTimeoutMs: opts.silenceTimeoutMs ?? 0,
    silenceMaxPrompts: opts.silenceMaxPrompts ?? 2,
  });
  const setupMsg = JSON.stringify({
    type: 'setup',
    sessionId: 'VX1',
    callSid: testCallSid(1),
    customParameters: { correlationId: session.correlationId },
  });
  const prompt = (voicePrompt: string) => JSON.stringify({ type: 'prompt', voicePrompt, last: true });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { repo, sink, sessions, scenarios, session, transport, conn, setupMsg, timers, model, memory, prompt, settle };
}

describe('RelayConnection (P1.9, P3.6, AC1.3, AC1.6)', () => {
  it('speaks the validated character reply as one text message marked last', async () => {
    const { conn, transport, setupMsg, prompt, model } = await setup();
    model.reply({ speech: 'You called. Good. Let us talk money.' });
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello, this is the incident lead.'));
    expect(transport.sent).toEqual([{ type: 'text', token: 'You called. Good. Let us talk money.', last: true }]);
  });

  it('ignores partial prompts', async () => {
    const { conn, transport, setupMsg, model } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: 'Hel', last: false }));
    expect(transport.sent).toEqual([]);
    expect(model.inputs).toHaveLength(0);
  });

  it('asks the caller to repeat unintelligible speech without calling the model (AC5.10)', async () => {
    const { conn, transport, setupMsg, prompt, model } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('  ... '));
    expect(persona('mara-voss').clarificationLines).toContain(transport.sent[0]?.token);
    expect(model.inputs).toHaveLength(0);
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

  it('ends the session and clears conversation memory on a normal close', async () => {
    const { conn, repo, session, setupMsg, prompt, memory } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    expect(memory.history(session.id)).toHaveLength(2);
    await conn.onClose(1000);
    expect((await repo.findById(T, session.id))?.status).toBe('ENDED');
    expect(memory.history(session.id)).toHaveLength(0);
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
    expect(state.stage).toBe('initial-contact');
  });
});

describe('interruption and silence (P3.6, P3.7, AC5.5, AC5.9)', () => {
  it('keeps only the heard part of an interrupted NPC line in memory', async () => {
    const { conn, setupMsg, prompt, model, memory, session } = await setup();
    model.reply({ speech: 'Listen carefully, because I will only say this once.' });
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    await conn.handleRaw(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'Listen carefully', durationUntilInterruptMs: 700 }));
    expect(memory.lastNpcLine(session.id)).toBe('Listen carefully...');
  });

  it('prompts a silent caller with persona lines, then ends the call', async () => {
    const { conn, transport, setupMsg, prompt, timers, settle, repo, session } = await setup({
      silenceTimeoutMs: 1000,
      silenceMaxPrompts: 2,
    });
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    const silence = persona('mara-voss').silenceLines;
    for (const expected of silence) {
      timers.runAll();
      await settle();
      expect(transport.sent.at(-1)?.token).toBe(expected);
    }
    timers.runAll(); // third silence: final message
    await settle();
    expect(transport.sent.at(-1)?.token).toMatch(/stepped away/);
    timers.runAll(); // delayed end
    await settle();
    expect(transport.sent.at(-1)).toEqual({ type: 'end' });
    expect((await repo.findById(T, session.id))?.endReason).toBe('silence_timeout');
  });

  it('any caller speech resets the silence count', async () => {
    const { conn, transport, setupMsg, prompt, timers, settle } = await setup({ silenceTimeoutMs: 1000, silenceMaxPrompts: 1 });
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    timers.runAll();
    await settle();
    await conn.handleRaw(prompt('Sorry, I am here.'));
    timers.runAll();
    await settle();
    // One silence prompt again, not the final message.
    expect(transport.sent.at(-1)?.token).toBe(persona('mara-voss').silenceLines[0]);
  });
});

describe('safety checks in the turn pipeline (P2.8, AC2.2, AC2.3)', () => {
  it('a stop phrase ends the scenario within one turn, without calling the model', async () => {
    const { conn, transport, setupMsg, prompt, repo, session, timers, model, settle } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Okay, stop simulation please.'));
    expect(transport.sent).toEqual([{ type: 'text', token: STOP_MESSAGE, last: true, interruptible: false }]);
    expect(model.inputs).toHaveLength(0);
    expect((await repo.findById(T, session.id))?.status).toBe('STOPPED_BY_TRAINEE');
    timers.runAll();
    await settle();
    expect(transport.sent.at(-1)).toEqual({ type: 'end' });
  });

  it('an emergency indicator stops the fiction, gives real-world guidance, and never resumes', async () => {
    const { conn, transport, setupMsg, prompt, repo, session, model, scenarios } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt("Wait, this isn't a simulation, someone is hurting me"));
    expect(transport.sent[0]).toEqual({ type: 'text', token: EMERGENCY_MESSAGE, last: true, interruptible: false });
    expect(model.inputs).toHaveLength(0);
    const stopped = await repo.findById(T, session.id);
    expect(stopped?.status).toBe('SAFETY_STOPPED');
    expect(stopped?.endReason).toBe('emergency_indicator');
    expect((await scenarios.load(T, session)).state.traineeTurns).toBe(0);

    await conn.handleRaw(prompt('Hello again?'));
    expect(transport.sent[1]).toEqual({ type: 'text', token: EMERGENCY_MESSAGE, last: true, interruptible: false });
    expect(model.inputs).toHaveLength(0);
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
