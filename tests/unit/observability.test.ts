import { describe, expect, it } from 'vitest';
import { Metrics, type Monotonic } from '../../src/observability/metrics.js';
import { createLogger } from '../../src/observability/logger.js';
import { RelayConnection, type RelayTransport } from '../../src/simulation/relay-connection.js';
import { CallLimiter } from '../../src/voice/call-limits.js';
import { FakeClock, LogSink, makeStack, persona, testCallSid } from '../helpers.js';

const T = { tenantId: 'tenant-a' };

class StepClock implements Monotonic {
  t = 1000;
  now(): number {
    return this.t;
  }
}

class Transport implements RelayTransport {
  readonly sent: Record<string, unknown>[] = [];
  send(s: string): void {
    this.sent.push(JSON.parse(s) as Record<string, unknown>);
  }
  close(): void {
    /* not needed */
  }
}

describe('metrics (P8.3)', () => {
  it('summarizes latency per kind with nearest-rank percentiles and counts events', () => {
    const m = new Metrics();
    for (const ms of [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) m.recordTurnLatency('npc', ms);
    m.recordTurnLatency('safety', 5);
    m.increment('interruptions');
    m.increment('interruptions');
    const s = m.snapshot();
    expect(s.turnLatencyMs.byKind.npc).toEqual({ count: 10, p50: 50, p95: 100, max: 100 });
    expect(s.turnLatencyMs.all.count).toBe(11);
    expect(s.counters).toEqual({ interruptions: 2 });
    expect(new Metrics().snapshot().turnLatencyMs.all).toEqual({ count: 0, p50: 0, p95: 0, max: 0 });
  });
});

describe('per-turn latency in the relay connection (P8.3, AC10.2)', () => {
  it('measures from the final prompt to the first text reply, per turn kind', async () => {
    const stack = makeStack();
    await stack.sessions.registerCall(T, testCallSid(1));
    const transport = new Transport();
    const metrics = new Metrics();
    const clock = new StepClock();
    const conn = new RelayConnection({
      tenant: T,
      sessions: stack.sessions,
      dialogue: stack.dialogue,
      transport,
      logger: stack.logger,
      timers: stack.timers,
      applicationReconnect: true,
      safetyEndDelayMs: 1000,
      silenceTimeoutMs: 0,
      silenceMaxPrompts: 0,
      handoffs: stack.handoffs,
      handoffEndDelayMs: 1000,
      metrics,
      monotonic: clock,
    });
    await conn.handleRaw(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    stack.model.enqueue('x'); // invalid model output -> fallback line
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: 'Hello.', last: true }));
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: '...', last: true }));
    await conn.handleRaw(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'Bad', durationUntilInterruptMs: 10 }));
    const s = metrics.snapshot();
    expect(Object.keys(s.turnLatencyMs.byKind).sort()).toEqual(['clarify', 'fallback']);
    expect(s.counters).toMatchObject({ model_failures: 1, interruptions: 1 });
    expect(stack.sink.records().filter((r) => r.msg === 'turn latency').map((r) => r.kind)).toEqual(['fallback', 'clarify']);
    expect(persona('mara-voss').fallbackLines).toContain(transport.sent[0]?.token);
  });

  it('records the exact elapsed time on the injected clock', async () => {
    const stack = makeStack();
    await stack.sessions.registerCall(T, testCallSid(1));
    const transport = new Transport();
    const metrics = new Metrics();
    const clock = new StepClock();
    const timedTransport: RelayTransport = {
      send: (s) => {
        transport.send(s);
      },
      close: () => undefined,
    };
    const conn = new RelayConnection({
      tenant: T,
      sessions: stack.sessions,
      dialogue: stack.dialogue,
      transport: timedTransport,
      logger: stack.logger,
      timers: stack.timers,
      applicationReconnect: true,
      safetyEndDelayMs: 1000,
      silenceTimeoutMs: 0,
      silenceMaxPrompts: 0,
      handoffs: stack.handoffs,
      handoffEndDelayMs: 1000,
      metrics,
      monotonic: clock,
    });
    await conn.handleRaw(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    // Advance the clock while the dialogue service is working: hook the fake model.
    const original = stack.model.generate.bind(stack.model);
    stack.model.generate = (input, signal) => {
      clock.t += 137.5;
      return original(input, signal);
    };
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: 'Hello there.', last: true }));
    expect(metrics.snapshot().turnLatencyMs.byKind.npc).toEqual({ count: 1, p50: 137.5, p95: 137.5, max: 137.5 });
  });
});

describe('call limiter (P8.4)', () => {
  it('reserves, binds, releases and expires slots', () => {
    const clock = new FakeClock();
    const l = new CallLimiter({ perCaller: 1, perTenant: 2, staleAfterMs: 1000, clock });
    const a = l.reserve('t', 'caller-a');
    expect(a.ok).toBe(true);
    if (a.ok) l.bind(a.token, 's1');
    expect(l.reserve('t', 'caller-a')).toEqual({ ok: false, reason: 'caller_busy' });
    const b = l.reserve('t', 'caller-b');
    expect(b.ok).toBe(true);
    expect(l.reserve('t', 'caller-c')).toEqual({ ok: false, reason: 'tenant_busy' });
    expect(l.reserve('other', 'caller-a').ok).toBe(true);
    if (b.ok) l.cancel(b.token);
    l.release('s1');
    expect(l.active('t')).toBe(0);
    const c = l.reserve('t', undefined);
    expect(c.ok).toBe(true);
    clock.advance(1001);
    expect(l.active('t')).toBe(0);
  });
});

describe('a late model reply after a timeout (P8.2, AC10.4)', () => {
  it('is ignored: the caller already heard the fallback and nothing else changes', async () => {
    const stack = makeStack({ modelTimeoutMs: 20 });
    const session = await stack.sessions.registerCall(T, testCallSid(1));
    let resolveLate: ((v: string) => void) | undefined;
    stack.model.generate = () =>
      new Promise<string>((resolve) => {
        resolveLate = resolve; // ignores the abort signal on purpose
      });
    const r = await stack.dialogue.handleTurn(T, session, 'Hello?');
    expect(r.kind).toBe('fallback');
    const before = (await stack.scenarios.load(T, session)).state;
    resolveLate?.(JSON.stringify({ speech: 'Too late.', observations: [], discloseFacts: [] }));
    await new Promise((res) => setTimeout(res, 30));
    expect((await stack.scenarios.load(T, session)).state).toEqual(before);
    expect(stack.memory.history(session.id).map((t) => t.text)).not.toContain('Too late.');
  });
});

describe('correlation ID fallback (AC10.1)', () => {
  it('lines without context get the process correlation ID; bound IDs are never duplicated', () => {
    const sink = new LogSink();
    const log = createLogger({ level: 'info', secrets: [], dest: sink, processCorrelationId: 'proc-test' });
    log.info('startup');
    log.child({ correlationId: 'req-1' }).info('request');
    log.info({ correlationId: 'job-1' }, 'job');
    expect(sink.records().map((r) => r.correlationId)).toEqual(['proc-test', 'req-1', 'job-1']);
    for (const line of sink.lines) expect(line.split('"correlationId"').length - 1).toBe(1);
  });
});
