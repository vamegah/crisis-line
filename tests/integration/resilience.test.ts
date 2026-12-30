import { afterEach, describe, expect, it } from 'vitest';
import { createUser, type AdminContext } from '../../src/admin/commands.js';
import { BUSY_MESSAGE, MAX_DURATION_MESSAGE } from '../../src/safety/notices.js';
import { sequentialIds, testCallSid, waitFor } from '../helpers.js';
import { closed, connect, Inbox, postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const CALLER_A = '+12065550101';
const CALLER_B = '+12065550102';
const CALLER_C = '+12065550103';
const isBusy = (body: string) => body.includes(BUSY_MESSAGE) && body.includes('<Hangup/>');

async function openCall(harness: Harness, n: number, from: string) {
  const res = await postSigned(harness, '/voice', voiceBody(testCallSid(n), from));
  return { res, busy: isBusy(res.body) };
}

describe('correlation IDs on every log line (AC10.1)', () => {
  it('every line from webhooks, the relay, dashboard requests and background work has exactly one correlationId', async () => {
    const h = await startHarness({ SAFETY_END_DELAY_MS: '20' });
    current = h;
    await openCall(h, 1, CALLER_A);
    await h.built.app.inject({ method: 'POST', url: '/voice', payload: 'CallSid=x' }); // unsigned: rejected
    const ws = new Inbox(await connect(h));
    ws.send({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) });
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    ws.send({ type: 'dtmf', digit: '1' });
    await ws.next();
    await ws.say('Hello.');
    ws.send({ type: 'interrupt', utteranceUntilInterrupt: 'Hel', durationUntilInterruptMs: 100 });
    ws.ws.send('not json');
    const gone = closed(ws.ws);
    ws.ws.close(1000);
    await gone;
    await waitFor(async () => (await h.repo.listScores(TENANT, (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.id ?? '')).length === 1);
    await h.built.app.inject({ method: 'GET', url: '/api/me' });
    await h.built.retention.purge(TENANT);

    expect(h.sink.lines.length).toBeGreaterThan(20);
    for (const line of h.sink.lines) {
      const rec = JSON.parse(line) as Record<string, unknown>;
      expect(typeof rec.correlationId, line).toBe('string');
      expect(line.split('"correlationId"').length - 1, line).toBe(1);
    }
  });
});

describe('concurrent call limits (P8.4, AC10.3)', () => {
  it('allows one call per caller; a second call from the same number hears the busy message until the first ends', async () => {
    const h = await startHarness();
    current = h;
    expect((await openCall(h, 1, CALLER_A)).busy).toBe(false);
    const second = await openCall(h, 2, CALLER_A);
    expect(second.res.statusCode).toBe(200);
    expect(second.busy).toBe(true);
    expect(await h.repo.findByCallSid(TENANT, testCallSid(2))).toBeUndefined();
    expect((await openCall(h, 3, CALLER_B)).busy).toBe(false);
    // A repeated webhook for an existing call is answered normally, without a new slot.
    expect((await openCall(h, 1, CALLER_A)).busy).toBe(false);
    expect(h.metrics.snapshot().counters.calls_rejected_caller_busy).toBe(1);

    const first = await h.repo.findByCallSid(TENANT, testCallSid(1));
    await h.built.sessions.end(TENANT, first?.id ?? '', 'done');
    expect((await openCall(h, 4, CALLER_A)).busy).toBe(false);
  });

  it('caps calls per tenant, also when webhooks arrive at the same time', async () => {
    const h = await startHarness({ MAX_CONCURRENT_CALLS_PER_TENANT: '2', MAX_CONCURRENT_CALLS_PER_CALLER: '5' });
    current = h;
    const results = await Promise.all(
      ['+12065550111', '+12065550112', '+12065550113', '+12065550114', '+12065550115'].map((from, i) => openCall(h, i + 1, from)),
    );
    expect(results.filter((r) => !r.busy)).toHaveLength(2);
    expect(results.filter((r) => r.busy)).toHaveLength(3);
    expect(h.metrics.snapshot().counters.calls_rejected_tenant_busy).toBe(3);
    expect(h.built.limiter.active(TENANT.tenantId)).toBe(2);
  });

  it('frees the slot when the Relay session ends through the Connect action callback', async () => {
    const h = await startHarness();
    current = h;
    await openCall(h, 1, CALLER_C);
    await postSigned(h, '/voice/action', {
      AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
      CallSid: testCallSid(1),
      CallStatus: 'completed',
      SessionId: 'VX1',
      SessionStatus: 'completed',
    });
    expect(h.built.limiter.active(TENANT.tenantId)).toBe(0);
    expect((await openCall(h, 2, CALLER_C)).busy).toBe(false);
  });
});

describe('maximum call duration (P8.4, decision 0007)', () => {
  it('ends the call with a closing message and reason max_duration', async () => {
    const h = await startHarness({ MAX_CALL_DURATION_MS: '300', SAFETY_END_DELAY_MS: '20' });
    current = h;
    await openCall(h, 1, CALLER_A);
    const ws = new Inbox(await connect(h));
    ws.send({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) });
    expect((await ws.next(5000)).token).toBe(MAX_DURATION_MESSAGE);
    expect(await ws.next()).toEqual({ type: 'end' });
    const s = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(s?.endReason).toBe('max_duration');
    expect(h.metrics.snapshot().counters.calls_ended_max_duration).toBe(1);
    ws.ws.close(1000);
  });
});

describe('boundary limits (AC10.5)', () => {
  it('closes a WebSocket that sends a message over 64 KB', async () => {
    const h = await startHarness();
    current = h;
    await openCall(h, 1, CALLER_A);
    const ws = await connect(h);
    const code = closed(ws);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'x'.repeat(70 * 1024), last: true }));
    expect(await code).toBe(1009);
  });

  it('rejects dashboard bodies over the limit and webhook bodies over 16 KB', async () => {
    const h = await startHarness();
    current = h;
    const a: AdminContext = { store: h.repo, tenant: TENANT, now: () => new Date(), newId: sequentialIds('b') };
    const { token } = await createUser(a, { role: 'scenario_author', label: 'author-1', days: 1 });
    const big = await h.built.app.inject({
      method: 'POST',
      url: '/api/scenarios/validate',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: JSON.stringify({ pad: 'x'.repeat(300 * 1024) }),
    });
    expect(big.statusCode).toBe(413);
    const hook = await h.built.app.inject({
      method: 'POST',
      url: '/voice',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `CallSid=${'x'.repeat(20_000)}`,
    });
    expect(hook.statusCode).toBe(413);
  });
});

describe('duplicate and delayed events (P8.2, AC10.4)', () => {
  it('a duplicate setup on a live call keeps one active session and records the duplicate', async () => {
    const h = await startHarness();
    current = h;
    await openCall(h, 1, CALLER_A);
    const ws = new Inbox(await connect(h));
    ws.send({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) });
    ws.send({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) });
    const id = (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.id ?? '';
    await waitFor(async () => (await h.repo.listEvents(TENANT, id)).some((e) => e.type === 'relay.setup_duplicate'));
    const events = await h.repo.listEvents(TENANT, id);
    expect(events.filter((e) => e.to === 'ACTIVE' && e.type === 'session.transition')).toHaveLength(1);
    ws.ws.close(1000);
  });

  it('a prompt that arrives after the session ended gets no character reply', async () => {
    const h = await startHarness({ SAFETY_END_DELAY_MS: '20' });
    current = h;
    await openCall(h, 1, CALLER_A);
    const ws = new Inbox(await connect(h));
    ws.send({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) });
    ws.send({ type: 'dtmf', digit: '2' });
    await ws.next();
    await ws.say('Stop the simulation.');
    expect(await ws.next()).toEqual({ type: 'end' });
    const calls = h.model.inputs.length;
    ws.send({ type: 'prompt', voicePrompt: 'Hello, anyone?', last: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(h.model.inputs.length).toBe(calls);
    expect(ws.messages.at(-1)).toEqual({ type: 'end' });
    ws.ws.close(1000);
  });

  it('a delayed setup after the reconnect window is refused', async () => {
    const h = await startHarness({ RECONNECT_GRACE_MS: '50' });
    current = h;
    await openCall(h, 1, CALLER_A);
    const ws1 = await connect(h);
    ws1.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    const g = closed(ws1);
    ws1.terminate();
    await g;
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.endReason === 'reconnect_timeout');
    const ws2 = await connect(h);
    const refused = closed(ws2);
    ws2.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1), connectionType: 'reconnect' }));
    expect(await refused).toBe(1000);
  });
});
