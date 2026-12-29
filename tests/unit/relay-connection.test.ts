import { describe, expect, it } from 'vitest';
import { RelayConnection, placeholderResponder, type RelayTransport } from '../../src/simulation/relay-connection.js';
import { SessionService } from '../../src/simulation/session-service.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { FakeClock, FakeTimers, LogSink, makeLogger, sequentialIds, testCallSid } from '../helpers.js';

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
  const sessions = new SessionService({
    repo,
    clock: new FakeClock(),
    newId: sequentialIds(),
    timers: new FakeTimers(),
    logger,
    reconnectGraceMs: 1000,
  });
  const session = await sessions.registerCall(T, testCallSid(1));
  const transport = new FakeTransport();
  const conn = new RelayConnection({
    tenant: T,
    sessions,
    responder: placeholderResponder,
    transport,
    logger,
    applicationReconnect: true,
  });
  const setupMsg = JSON.stringify({
    type: 'setup',
    sessionId: 'VX1',
    callSid: testCallSid(1),
    customParameters: { correlationId: session.correlationId },
  });
  return { repo, sink, sessions, session, transport, conn, setupMsg };
}

describe('RelayConnection (P1.9, AC1.3, AC1.6)', () => {
  it('replies to a completed caller turn with one text message marked last', async () => {
    const { conn, transport, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: 'Hello', last: true }));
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
    const { conn, transport, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: '  ', last: true }));
    expect(transport.sent[0]?.token).toMatch(/did not catch that/);
  });

  it('ignores messages before setup, invalid JSON and unknown types', async () => {
    const { conn, transport } = await setup();
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: 'Hello', last: true }));
    await conn.handleRaw('{oops');
    await conn.handleRaw(JSON.stringify({ type: 'mystery' }));
    expect(transport.sent).toEqual([]);
  });

  it('does not log caller speech', async () => {
    const { conn, sink, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: 'secret words here', last: true }));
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
