import { afterEach, describe, expect, it } from 'vitest';
import { createUser, type AdminContext } from '../../src/admin/commands.js';
import { buildApp, type BuiltApp } from '../../src/app.js';
import { Alerter, alertForEndReason } from '../../src/observability/alerts.js';
import { Metrics } from '../../src/observability/metrics.js';
import { missedItems } from '../../src/reports/service.js';
import { buildEvidence } from '../../src/scoring/evidence.js';
import { RubricRegistry } from '../../src/scoring/rubric.js';
import { scoreEvidence } from '../../src/scoring/scorer.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { FIXTURE_TRANSCRIPT, scoreFixture } from '../fixtures/scoring-fixture.js';
import {
  FakeClock,
  FakeDialogueModel,
  LogSink,
  makeConfig,
  makeLogger,
  makePersonas,
  makeRegistry,
  makeRubrics,
  sequentialIds,
  testCallSid,
  waitFor,
} from '../helpers.js';
import { closed, connect, postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

let current: Harness | undefined;
let extra: BuiltApp | undefined;
afterEach(async () => {
  await current?.built.app.close();
  await extra?.app.close();
  current = undefined;
  extra = undefined;
});

const adminFor = (h: Harness, tenant = TENANT): AdminContext => ({ store: h.repo, tenant, now: () => new Date(), newId: sequentialIds(`a-${tenant.tenantId}`) });

describe('G1: frequently missed rubric items', () => {
  it('counts, per dimension, how often it counted and was not achieved, most missed first', () => {
    const rubric = makeRubrics().get('negotiation-core', '1.0.0');
    if (!rubric) throw new Error('rubric missing');
    const scenario = { id: 'harbor-freight-ransomware', version: '1.0.0' };
    const strong = scoreFixture(); // every dimension achieved
    const weak = scoreEvidence(rubric, scenario, buildEvidence(FIXTURE_TRANSCRIPT.filter((t) => t.turnId === 'T1'), []));
    const items = missedItems([strong, weak, weak]);
    expect(items.slice(0, 3).map((i) => [i.dimension, i.missed, i.assessed, i.missedPercent])).toEqual([
      ['open-questions', 2, 3, 66.7],
      ['tactical-empathy', 2, 3, 66.7],
      ['verification', 2, 3, 66.7],
    ]);
    // Excluded dimensions (too few turns, no outcome) are not counted as assessed in the weak calls.
    expect(items.find((i) => i.dimension === 'secured-time')).toMatchObject({ assessed: 1, missed: 0 });
  });

  it('appears in the cohort report and matches a recount from the store', async () => {
    const h = await startHarness({ MAX_CONCURRENT_CALLS_PER_CALLER: '5' });
    current = h;
    const a = adminFor(h);
    const admin = await createUser(a, { role: 'tenant_admin', label: 'admin', days: 1 });
    for (const [n, lines] of [
      [1, ['Hello.', 'What would it take to get more time?', 'It sounds like you are under pressure.']],
      [2, ['Hello.']],
    ] as const) {
      const s = await h.built.sessions.registerCall(TENANT, testCallSid(n));
      await h.built.sessions.attachConnection(TENANT, { callSid: testCallSid(n), relaySessionId: `VX${String(n)}`, reconnect: false });
      await h.built.consent.respond(TENANT, s.id, { method: 'dtmf', answer: 'granted' });
      for (const line of lines) await h.built.dialogue.handleTurn(TENANT, s, line);
      await h.built.sessions.end(TENANT, s.id, 'done');
      await waitFor(async () => (await h.repo.listScores(TENANT, s.id)).length === 1);
    }
    const res = await h.built.app.inject({ method: 'GET', url: '/api/reports/cohort', headers: { authorization: `Bearer ${admin.token}` } });
    const report = res.json<{ scenarios: { missedItems: { dimension: string; missed: number; assessed: number }[] }[] }>();
    // Recount independently from stored results.
    const counts = new Map<string, { missed: number; assessed: number }>();
    for (const s of await h.repo.listSessions(TENANT)) {
      const latest = (await h.repo.listScores(TENANT, s.id)).at(-1);
      if (latest?.status !== 'scored') continue;
      for (const d of (JSON.parse(latest.result) as { dimensions: { id: string; counted: boolean; achieved: boolean }[] }).dimensions) {
        if (!d.counted) continue;
        const c = counts.get(d.id) ?? { missed: 0, assessed: 0 };
        c.assessed += 1;
        if (!d.achieved) c.missed += 1;
        counts.set(d.id, c);
      }
    }
    const reported = report.scenarios[0]?.missedItems ?? [];
    expect(reported.length).toBe(counts.size);
    for (const i of reported) expect({ missed: i.missed, assessed: i.assessed }).toEqual(counts.get(i.dimension));
  });
});

describe('G3: latency per character', () => {
  it('keeps percentiles per character and leaves turns without a character out of that view', () => {
    const m = new Metrics();
    m.recordTurnLatency('npc', 10, 'mara-voss');
    m.recordTurnLatency('npc', 30, 'mara-voss');
    m.recordTurnLatency('npc', 20, 'dale-pruitt');
    m.recordTurnLatency('safety', 1);
    const s = m.snapshot().turnLatencyMs;
    expect(s.byCharacter).toEqual({
      'dale-pruitt': { count: 1, p50: 20, p95: 20, max: 20 },
      'mara-voss': { count: 2, p50: 10, p95: 30, max: 30 },
    });
    expect(s.all.count).toBe(4);
  });
});

describe('G4: per-tenant dashboard rate limit', () => {
  it('limits a tenant across tokens, while another tenant is unaffected', async () => {
    const h = await startHarness({ DASHBOARD_TENANT_RATE_LIMIT_PER_MINUTE: '3', DASHBOARD_RATE_LIMIT_PER_MINUTE: '1000' });
    current = h;
    const a = adminFor(h);
    const t1 = await createUser(a, { role: 'trainer', label: 'trainer-1', days: 1 });
    const t2 = await createUser(a, { role: 'trainer', label: 'trainer-2', days: 1 });
    const other = await createUser(adminFor(h, { tenantId: 'tenant-b' }), { role: 'trainer', label: 'trainer-b', days: 1 });
    const get = async (token: string) =>
      (await h.built.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } })).statusCode;
    const codes = [await get(t1.token), await get(t2.token), await get(t1.token), await get(t2.token)];
    expect(codes).toEqual([200, 200, 200, 429]);
    expect(await get(other.token)).toBe(200);
  });
});

describe('G5: alerts for dropped calls and scoring failures', () => {
  it('maps end reasons to alert kinds', () => {
    expect(['reconnect_timeout', 'ws_dropped_1006', 'handoff_failed', 'handoff_timeout', 'model_unavailable', 'done', 'stop_phrase', undefined].map(alertForEndReason)).toEqual([
      'call_dropped',
      'call_dropped',
      'handoff_failed',
      'handoff_failed',
      'model_unavailable',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('keeps the newest 50 alerts and counts them', () => {
    const sink = new LogSink();
    const metrics = new Metrics();
    const a = new Alerter({ logger: makeLogger(sink), clock: new FakeClock(), metrics });
    for (let i = 0; i < 55; i++) a.raise('call_dropped', { correlationId: `c-${String(i)}`, detail: 'x' });
    expect(a.recent()).toHaveLength(50);
    expect(a.recent()[0]?.correlationId).toBe('c-54');
    expect(metrics.snapshot().counters.alerts_call_dropped).toBe(55);
    expect(sink.records().filter((r) => r.msg === 'ALERT' && r.alert === 'call_dropped')).toHaveLength(55);
  });

  it('raises call_dropped when a dropped call is never reconnected, visible to admins in /api/metrics', async () => {
    const h = await startHarness({ RECONNECT_GRACE_MS: '50' });
    current = h;
    const admin = await createUser(adminFor(h), { role: 'tenant_admin', label: 'admin', days: 1 });
    await postSigned(h, '/voice', voiceBody(testCallSid(1), '+12065550131'));
    const ws = await connect(h);
    ws.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    const gone = closed(ws);
    ws.terminate();
    await gone;
    await waitFor(() => h.built.alerter.recent().some((x) => x.kind === 'call_dropped'));
    const res = await h.built.app.inject({ method: 'GET', url: '/api/metrics', headers: { authorization: `Bearer ${admin.token}` } });
    const body = res.json<{ recentAlerts: { kind: string; correlationId: string }[]; metrics: { counters: Record<string, number> } }>();
    const session = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(body.recentAlerts[0]).toMatchObject({ kind: 'call_dropped', correlationId: session?.correlationId });
    expect(body.metrics.counters.alerts_call_dropped).toBe(1);
    expect(h.sink.records().some((r) => r.msg === 'ALERT' && r.alert === 'call_dropped')).toBe(true);
  });

  it('raises scoring_failed when a finished session cannot be scored', async () => {
    const repo = new InMemorySessionRepository();
    const built = await buildApp({
      config: makeConfig(),
      logger: makeLogger(new LogSink()),
      store: repo,
      registry: makeRegistry(),
      personas: makePersonas(),
      rubrics: new RubricRegistry([]), // no rubric applies
      publishedScenarios: new Set(['harbor-freight-ransomware@1.0.0']),
      model: new FakeDialogueModel(),
    });
    extra = built;
    const s = await built.sessions.registerCall({ tenantId: 'demo-tenant' }, testCallSid(1));
    await built.sessions.end({ tenantId: 'demo-tenant' }, s.id, 'done');
    await waitFor(() => built.alerter.recent().some((x) => x.kind === 'scoring_failed'));
    expect(built.alerter.recent()[0]).toMatchObject({ kind: 'scoring_failed', sessionId: s.id, detail: 'no applicable rubric' });
  });
});
