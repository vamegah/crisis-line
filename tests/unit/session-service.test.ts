import { describe, expect, it } from 'vitest';
import { SessionService } from '../../src/simulation/session-service.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { DEMO_SCENARIO, FakeClock, FakeTimers, LogSink, makeLogger, sequentialIds, testCallSid } from '../helpers.js';

const T1 = { tenantId: 'tenant-a' };
const T2 = { tenantId: 'tenant-b' };

function setup(graceMs = 1000) {
  const repo = new InMemorySessionRepository();
  const timers = new FakeTimers();
  const svc = new SessionService({
    repo,
    clock: new FakeClock(),
    newId: sequentialIds(),
    timers,
    logger: makeLogger(new LogSink()),
    reconnectGraceMs: graceMs,
    defaultScenario: DEMO_SCENARIO,
  });
  return { repo, timers, svc };
}

describe('SessionService (P1.8, AC1.3, AC1.4, AC1.7)', () => {
  it('creates one session per callSid, even for duplicate webhooks', async () => {
    const { svc, repo } = setup();
    const a = await svc.registerCall(T1, testCallSid(1));
    const b = await svc.registerCall(T1, testCallSid(1));
    expect(b.id).toBe(a.id);
    expect(b.correlationId).toBe(a.correlationId);
    const events = await repo.listEvents(T1, a.id);
    expect(events.map((e) => e.type)).toEqual(['session.created', 'webhook.duplicate']);
  });

  it('activates on setup and records the transition with reason and correlation ID', async () => {
    const { svc, repo } = setup();
    const s = await svc.registerCall(T1, testCallSid(1));
    const r = await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    expect(r?.session.status).toBe('ACTIVE');
    const events = await repo.listEvents(T1, s.id);
    expect(events.at(-1)).toMatchObject({
      type: 'session.transition',
      from: 'CREATED',
      to: 'ACTIVE',
      reason: 'relay_setup',
      correlationId: s.correlationId,
      seq: 2,
    });
  });

  it('treats a duplicate initial setup as the same session', async () => {
    const { svc } = setup();
    await svc.registerCall(T1, testCallSid(1));
    await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    const r = await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    expect(r?.duplicate).toBe(true);
    expect(r?.session.connectionCount).toBe(2);
  });

  it('resumes after a drop when a reconnect arrives within the grace window', async () => {
    const { svc, repo, timers } = setup();
    const s = await svc.registerCall(T1, testCallSid(1));
    await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    await svc.connectionClosed(T1, s.id, { reconnectExpected: true, reason: 'ws_dropped_1006' });
    expect((await repo.findById(T1, s.id))?.status).toBe('DISCONNECTED');
    expect(timers.pending.size).toBe(1);

    const r = await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: true });
    expect(r?.resumed).toBe(true);
    expect(r?.session.status).toBe('ACTIVE');
    expect(timers.pending.size).toBe(0);
  });

  it('ends the session when no reconnect arrives', async () => {
    const { svc, repo, timers } = setup();
    const s = await svc.registerCall(T1, testCallSid(1));
    await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    await svc.connectionClosed(T1, s.id, { reconnectExpected: true, reason: 'ws_dropped_1006' });
    timers.runAll();
    await new Promise((r) => setTimeout(r, 0));
    const ended = await repo.findById(T1, s.id);
    expect(ended?.status).toBe('ENDED');
    expect(ended?.endReason).toBe('reconnect_timeout');
  });

  it('ends immediately on a normal close', async () => {
    const { svc, repo } = setup();
    const s = await svc.registerCall(T1, testCallSid(1));
    await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    await svc.connectionClosed(T1, s.id, { reconnectExpected: false, reason: 'ws_closed' });
    expect((await repo.findById(T1, s.id))?.status).toBe('ENDED');
  });

  it('refuses to reattach an ended session', async () => {
    const { svc } = setup();
    const s = await svc.registerCall(T1, testCallSid(1));
    await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    await svc.end(T1, s.id, 'test');
    expect(
      await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: true }),
    ).toBeUndefined();
  });

  it('records the scenario id and version on the session (AC3.2)', async () => {
    const { svc } = setup();
    const s = await svc.registerCall(T1, testCallSid(1));
    expect([s.scenarioId, s.scenarioVersion]).toEqual([DEMO_SCENARIO.id, DEMO_SCENARIO.version]);
  });

  it('stops a session for a stop phrase or safety check, and only once', async () => {
    const { svc, repo } = setup();
    const s = await svc.registerCall(T1, testCallSid(1));
    await svc.attachConnection(T1, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    await svc.stop(T1, s.id, 'SAFETY_STOPPED', 'emergency_indicator');
    await svc.stop(T1, s.id, 'STOPPED_BY_TRAINEE', 'stop_phrase');
    const stopped = await repo.findById(T1, s.id);
    expect(stopped?.status).toBe('SAFETY_STOPPED');
    expect(stopped?.endReason).toBe('emergency_indicator');
  });

  it('keeps tenants isolated', async () => {
    const { svc, repo } = setup();
    const a = await svc.registerCall(T1, testCallSid(1));
    expect(await repo.findById(T2, a.id)).toBeUndefined();
    expect(await repo.findByCallSid(T2, testCallSid(1))).toBeUndefined();
    expect(await repo.listEvents(T2, a.id)).toEqual([]);
    const b = await svc.registerCall(T2, testCallSid(1));
    expect(b.id).not.toBe(a.id);
    await expect(repo.save(T2, a)).rejects.toThrow('tenant mismatch');
  });
});
