import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { addToCohort, createCohort, createUser, newUserToken, revokeToken, type AdminContext } from '../../src/admin/commands.js';
import { DASHBOARD_CSP } from '../../src/admin/dashboard.js';
import { ROLE_PERMISSIONS, type Permission } from '../../src/admin/rbac.js';
import { buildApp, type BuiltApp } from '../../src/app.js';
import { isTerminal } from '../../src/simulation/lifecycle.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { ROLES, type Role } from '../../src/store/types.js';
import {
  FakeClock,
  FakeDialogueModel,
  LogSink,
  makeConfig,
  makeLogger,
  makePersonas,
  makeRegistry,
  makeRubrics,
  PUBLISHED_SCENARIOS,
  sequentialIds,
  testCallSid,
  waitFor,
} from '../helpers.js';

const TENANT = { tenantId: 'demo-tenant' };
const OTHER = { tenantId: 'tenant-b' };

interface World {
  built: BuiltApp;
  repo: InMemorySessionRepository;
  model: FakeDialogueModel;
  clock: FakeClock;
  tokens: Record<'admin' | 'trainer' | 'lonelyTrainer' | 'trainee' | 'author' | 'otherTenantAdmin', string>;
  sessions: Record<'t1' | 't2' | 't3' | 'unlinked', string>;
}

let current: World | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

async function world(): Promise<World> {
  const repo = new InMemorySessionRepository();
  const model = new FakeDialogueModel();
  const clock = new FakeClock();
  const built = await buildApp({
    config: makeConfig({ DASHBOARD_RATE_LIMIT_PER_MINUTE: '1000' }),
    logger: makeLogger(new LogSink()),
    store: repo,
    registry: makeRegistry(),
    personas: makePersonas(),
    rubrics: makeRubrics(),
    publishedScenarios: new Set(PUBLISHED_SCENARIOS),
    model,
    clock,
    newId: sequentialIds('w'),
  });
  const admin = (tenant = TENANT): AdminContext => ({ store: repo, tenant, now: () => clock.now(), newId: sequentialIds(`a-${tenant.tenantId}`) });
  const a = admin();

  for (const t of ['t1', 't2', 't3']) await repo.getOrCreateTrainee(TENANT, { callerKey: `key-${t}`, newId: t, now: clock.now().toISOString() });
  const run = async (n: number, traineeId: string | undefined, lines: string[]) => {
    const s = await built.sessions.registerCall(TENANT, testCallSid(n), traineeId === undefined ? {} : { traineeId });
    await built.sessions.attachConnection(TENANT, { callSid: testCallSid(n), relaySessionId: `VX${String(n)}`, reconnect: false });
    await built.consent.respond(TENANT, s.id, { method: 'dtmf', answer: 'granted' });
    for (const line of lines) await built.dialogue.handleTurn(TENANT, s, line);
    await built.sessions.end(TENANT, s.id, 'done');
    await waitFor(async () => (await repo.listScores(TENANT, s.id)).length === 1);
    return s.id;
  };
  const sessions = {
    t1: await run(1, 't1', ['Hello.', 'What would it take to get more time?', 'It sounds like you are under pressure.']),
    t2: await run(2, 't2', ['Hello.', 'We will pay, just give us the key.', 'How do we know you have our data?']),
    t3: await run(3, 't3', ['Hello.']),
    unlinked: await run(4, undefined, ['Hello.']),
  };

  const mk = async (role: Role, label: string, ctx: AdminContext = a) => createUser(ctx, { role, label, days: 30 });
  const adminUser = await mk('tenant_admin', 'admin-1');
  const trainer = await mk('trainer', 'trainer-1');
  const lonely = await mk('trainer', 'trainer-2');
  const trainee = await mk('trainee', 'trainee-1');
  await repo.setUserTrainee(TENANT, trainee.user.id, 't1');
  const author = await mk('scenario_author', 'author-1');
  const otherAdmin = await mk('tenant_admin', 'admin-b', admin(OTHER));
  const cohort = await createCohort(a, 'Incident team');
  await addToCohort(a, { cohortId: cohort.id, trainerUserId: trainer.user.id });
  await addToCohort(a, { cohortId: cohort.id, traineeId: 't1' });
  await addToCohort(a, { cohortId: cohort.id, traineeId: 't2' });

  current = {
    built,
    repo,
    model,
    clock,
    tokens: {
      admin: adminUser.token,
      trainer: trainer.token,
      lonelyTrainer: lonely.token,
      trainee: trainee.token,
      author: author.token,
      otherTenantAdmin: otherAdmin.token,
    },
    sessions,
  };
  return current;
}

async function call(w: World, method: 'GET' | 'POST' | 'DELETE', url: string, token?: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await w.built.app.inject({
    method,
    url,
    headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...headers },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, body: res.json<Record<string, unknown>>(), headers: res.headers };
}

const ids = (body: Record<string, unknown>) => (body.sessions as { id: string }[]).map((s) => s.id).sort();

describe('dashboard authentication (P7.1, AC9.5)', () => {
  it('rejects missing, malformed, unknown, expired and revoked tokens with 401', async () => {
    const w = await world();
    expect((await call(w, 'GET', '/api/me')).status).toBe(401);
    expect((await call(w, 'GET', '/api/me', 'not a token')).status).toBe(401);
    expect((await call(w, 'GET', '/api/me', 'cl_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(401);
    expect((await call(w, 'GET', '/api/me', w.tokens.trainer)).status).toBe(200);
    w.clock.advance(31 * 24 * 60 * 60 * 1000);
    expect((await call(w, 'GET', '/api/me', w.tokens.trainer)).status).toBe(401);
  });

  it('a revoked token stops working', async () => {
    const w = await world();
    const a: AdminContext = { store: w.repo, tenant: TENANT, now: () => w.clock.now(), newId: sequentialIds('r') };
    const users = await w.repo.listUsers(TENANT);
    const trainer = users.find((u) => u.label === 'trainer-1');
    const t = await newUserToken(a, { userId: trainer?.id ?? '', days: 1 });
    expect((await call(w, 'GET', '/api/me', t.token)).status).toBe(200);
    await revokeToken(a, t.tokenId);
    expect((await call(w, 'GET', '/api/me', t.token)).status).toBe(401);
    expect((await call(w, 'GET', '/api/me', w.tokens.trainer)).status).toBe(200);
  });

  it('takes the tenant from the token and ignores a client-supplied tenant', async () => {
    const w = await world();
    const other = await call(w, 'GET', '/api/sessions?tenantId=demo-tenant', w.tokens.otherTenantAdmin, undefined, { 'x-tenant-id': 'demo-tenant' });
    expect(other.status).toBe(200);
    expect(other.body.sessions).toEqual([]);
    expect((await call(w, 'GET', `/api/sessions/${w.sessions.t1}?tenantId=demo-tenant`, w.tokens.otherTenantAdmin)).status).toBe(404);
    const mine = await call(w, 'GET', '/api/sessions?tenantId=tenant-b', w.tokens.admin, undefined, { 'x-tenant-id': 'tenant-b' });
    expect(ids(mine.body)).toEqual(Object.values(w.sessions).sort());
  });
});

describe('role-based access (P7.1, P7.6, AC9.4)', () => {
  const ENDPOINTS: { method: 'GET' | 'POST' | 'DELETE'; url: (w: World) => string; permission: Permission; body?: unknown }[] = [
    { method: 'GET', url: () => '/api/sessions', permission: 'sessions.read' },
    { method: 'GET', url: (w) => `/api/sessions/${w.sessions.t1}`, permission: 'sessions.read' },
    { method: 'POST', url: (w) => `/api/sessions/${w.sessions.t1}/rescore`, permission: 'scores.rescore' },
    { method: 'GET', url: () => '/api/reports/cohort', permission: 'reports.cohort' },
    { method: 'GET', url: () => '/api/reports/trainees/t1', permission: 'reports.trainee' },
    { method: 'GET', url: () => '/api/scenarios', permission: 'scenarios.list' },
    { method: 'GET', url: () => '/api/scenarios/harbor-freight-ransomware/1.0.0', permission: 'scenarios.read' },
    { method: 'POST', url: () => '/api/scenarios/validate', permission: 'scenarios.validate', body: { not: 'a scenario' } },
    { method: 'DELETE', url: () => '/api/trainees/t3', permission: 'trainees.delete' },
    { method: 'GET', url: () => '/api/audit', permission: 'audit.read' },
    { method: 'GET', url: () => '/api/metrics', permission: 'metrics.read' },
  ];
  const tokenFor = (w: World, role: Role) =>
    ({ tenant_admin: w.tokens.admin, trainer: w.tokens.trainer, trainee: w.tokens.trainee, scenario_author: w.tokens.author })[role];

  it.each(ROLES)('denies every action outside the %s role with 403', async (role) => {
    const w = await world();
    const denied = ENDPOINTS.filter((e) => !ROLE_PERMISSIONS[role].includes(e.permission));
    // Every role except Tenant Admin has at least one denied endpoint.
    expect(denied.length === 0).toBe(role === 'tenant_admin');
    for (const e of denied) {
      const r = await call(w, e.method, e.url(w), tokenFor(w, role), e.body);
      expect(r.status, `${role} ${e.method} ${e.url(w)}`).toBe(403);
      expect(r.body).toEqual({ label: 'SIMULATION', error: 'forbidden' });
    }
    for (const e of ENDPOINTS.filter((x) => ROLE_PERMISSIONS[role].includes(x.permission))) {
      const r = await call(w, e.method, e.url(w), tokenFor(w, role), e.body);
      expect(r.status, `${role} ${e.method} ${e.url(w)}`).not.toBe(403);
    }
  });

  it('a trainee sees only their own sessions and report', async () => {
    const w = await world();
    expect(ids((await call(w, 'GET', '/api/sessions', w.tokens.trainee)).body)).toEqual([w.sessions.t1]);
    expect((await call(w, 'GET', `/api/sessions/${w.sessions.t2}`, w.tokens.trainee)).status).toBe(404);
    expect((await call(w, 'GET', '/api/reports/trainees/t1', w.tokens.trainee)).status).toBe(200);
    expect((await call(w, 'GET', '/api/reports/trainees/t2', w.tokens.trainee)).status).toBe(404);
  });

  it('a trainer sees only their cohort; a trainer without a cohort sees nothing', async () => {
    const w = await world();
    expect(ids((await call(w, 'GET', '/api/sessions', w.tokens.trainer)).body)).toEqual([w.sessions.t1, w.sessions.t2].sort());
    expect((await call(w, 'GET', `/api/sessions/${w.sessions.t3}`, w.tokens.trainer)).status).toBe(404);
    expect((await call(w, 'GET', `/api/sessions/${w.sessions.unlinked}`, w.tokens.trainer)).status).toBe(404);
    expect((await call(w, 'POST', `/api/sessions/${w.sessions.t3}/rescore`, w.tokens.trainer)).status).toBe(404);
    expect((await call(w, 'GET', '/api/reports/trainees/t3', w.tokens.trainer)).status).toBe(404);
    expect(ids((await call(w, 'GET', '/api/sessions', w.tokens.lonelyTrainer)).body)).toEqual([]);
  });

  it('a tenant admin sees every session, including calls not linked to a trainee', async () => {
    const w = await world();
    expect(ids((await call(w, 'GET', '/api/sessions', w.tokens.admin)).body)).toEqual(Object.values(w.sessions).sort());
  });
});

describe('session view, re-score and reports (P7.2, P7.4, AC9.1, AC9.2, AC9.6)', () => {
  it('shows scenario version, timeline, handoffs, transcript, scores and feedback', async () => {
    const w = await world();
    const { status, body } = await call(w, 'GET', `/api/sessions/${w.sessions.t1}`, w.tokens.trainer);
    expect(status).toBe(200);
    expect(body.label).toBe('SIMULATION');
    expect(body.scenario).toEqual({ id: 'harbor-freight-ransomware', version: '1.0.0', title: 'Harbor Freight Logistics: ransomware negotiation' });
    expect((body.timeline as { to?: string }[]).map((e) => e.to)).toEqual(['CREATED', 'ACTIVE', 'ENDED']);
    expect(body.handoffs).toEqual([]);
    expect((body.transcript as { turns: unknown[] }).turns).toHaveLength(6);
    expect((body.scores as { status: string }[])[0]?.status).toBe('scored');
    expect((body.feedback as { moments: { turnId: string }[] }).moments.length).toBeGreaterThan(0);
  });

  it('a trainer re-score appends a record and is audited with the user id', async () => {
    const w = await world();
    const r = await call(w, 'POST', `/api/sessions/${w.sessions.t1}/rescore`, w.tokens.trainer);
    expect(r.status).toBe(201);
    expect((await w.repo.listScores(TENANT, w.sessions.t1)).map((s) => s.reason)).toEqual(['session_end', 'rescore']);
    const entry = (await w.repo.listAudit(TENANT)).find((e) => e.action === 'score.rescored');
    expect(entry?.actor).toMatch(/^user:user-/);
  });

  it('cohort report figures equal values recomputed from the store (AC9.3)', async () => {
    const w = await world();
    for (const [token, visible] of [
      [w.tokens.trainer, ['t1', 't2']],
      [w.tokens.admin, undefined],
    ] as const) {
      const { body } = await call(w, 'GET', '/api/reports/cohort', token);
      const sessions = (await w.repo.listSessions(TENANT)).filter(
        (s) => isTerminal(s.status) && (visible === undefined || (s.traineeId !== undefined && (visible as readonly string[]).includes(s.traineeId))),
      );
      let completed = 0;
      const percents: number[] = [];
      for (const s of sessions) {
        const events = await w.repo.listScenarioEvents(TENANT, s.id);
        if (events.some((e) => e.records.includes('"kind":"outcome"'))) completed += 1;
        const latest = (await w.repo.listScores(TENANT, s.id)).at(-1);
        if (latest?.status === 'scored' && latest.overallPercent !== undefined) percents.push(latest.overallPercent);
      }
      const expected = {
        sessions: sessions.length,
        completed,
        completionRatePercent: Math.round((completed / sessions.length) * 1000) / 10,
        scored: percents.length,
        averageScorePercent: Math.round((percents.reduce((x, y) => x + y, 0) / percents.length) * 10) / 10,
      };
      expect((body.scenarios as unknown[])[0]).toMatchObject(expected);
      expect(body.trainees).toBe(new Set(sessions.map((s) => s.traineeId).filter(Boolean)).size);
    }
  });

  it('the trainee report lists score history per trainee', async () => {
    const w = await world();
    const { body } = await call(w, 'GET', '/api/reports/trainees/t2', w.tokens.trainer);
    expect(body.label).toBe('SIMULATION');
    expect((body.scoreHistory as { sessionId: string }[]).map((h) => h.sessionId)).toEqual([w.sessions.t2]);
    expect((body.scenarios as { sessions: number }[])[0]?.sessions).toBe(1);
  });
});

describe('scenarios for authors (P7.3, AC9.7)', () => {
  it('lists versions with publish state; trainers see no scenario content', async () => {
    const w = await world();
    const list = await call(w, 'GET', '/api/scenarios', w.tokens.trainer);
    expect(list.body.scenarios).toEqual([
      expect.objectContaining({ id: 'brightline-contaminated-batch', version: '1.0.0', published: true }),
      expect.objectContaining({ id: 'cobalt-ridge-billing-dispute', version: '1.0.0', published: true }),
      expect.objectContaining({ id: 'harbor-freight-ransomware', version: '1.0.0', published: true }),
      expect.objectContaining({ id: 'harbor-freight-ransomware', version: '1.1.0', published: true }),
      expect.objectContaining({ id: 'kestrel-lane-outage-bridge', version: '1.0.0', published: true }),
    ]);
    expect(JSON.stringify(list.body)).not.toContain('reused VPN password');
    const full = await call(w, 'GET', '/api/scenarios/harbor-freight-ransomware/1.0.0', w.tokens.author);
    expect(JSON.stringify(full.body)).toContain('reused VPN password');
  });

  it('validates drafts and refuses to accept an edit of a published version', async () => {
    const w = await world();
    const raw = JSON.parse(readFileSync('scenarios/harbor-freight-ransomware/1.0.0.json', 'utf8')) as Record<string, unknown>;
    const same = await call(w, 'POST', '/api/scenarios/validate', w.tokens.author, { ...raw, title: 'Edited title' });
    expect(same.body).toMatchObject({ valid: false });
    expect(JSON.stringify(same.body.issues)).toMatch(/already published/);
    // 1.1.0 is published too (G8), so a new draft takes the next unused version.
    const published11 = await call(w, 'POST', '/api/scenarios/validate', w.tokens.author, { ...raw, version: '1.1.0', title: 'Edited title' });
    expect(published11.body).toMatchObject({ valid: false });
    const next = await call(w, 'POST', '/api/scenarios/validate', w.tokens.author, { ...raw, version: '1.2.0', title: 'Edited title' });
    expect(next.body).toMatchObject({ valid: true, id: 'harbor-freight-ransomware', version: '1.2.0' });
    const bad = await call(w, 'POST', '/api/scenarios/validate', w.tokens.author, { ...raw, version: '1.2.0', initialStage: 'nowhere' });
    expect(bad.body.valid).toBe(false);
    expect((bad.body.issues as string[]).length).toBeGreaterThan(0);
  });
});

describe('admin actions (P5.7 route, AC7.5)', () => {
  it('deletes a trainee through the API and records the admin user in the audit log', async () => {
    const w = await world();
    const r = await call(w, 'DELETE', '/api/trainees/t3', w.tokens.admin);
    expect(r).toMatchObject({ status: 200, body: { deleted: true } });
    expect(await w.repo.findById(TENANT, w.sessions.t3)).toBeUndefined();
    expect((await call(w, 'DELETE', '/api/trainees/t3', w.tokens.admin)).status).toBe(404);
    const audit = await call(w, 'GET', '/api/audit', w.tokens.admin);
    expect((audit.body.entries as { action: string; actor: string }[]).find((e) => e.action === 'trainee.deleted')?.actor).toMatch(/^user:/);
  });
});

describe('dashboard page (P7.5, AC2.4)', () => {
  it('serves the page with the SIMULATION label and a strict content security policy', async () => {
    const w = await world();
    const res = await w.built.app.inject({ method: 'GET', url: '/dashboard' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('class="simulation-banner"');
    expect(res.body).toContain('SIMULATION');
    expect(res.headers['content-security-policy']).toBe(DASHBOARD_CSP);
    expect(res.headers['x-frame-options']).toBe('DENY');
    const js = await w.built.app.inject({ method: 'GET', url: '/dashboard/app.js' });
    expect(js.headers['content-type']).toMatch(/javascript/);
    expect(js.body).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|eval\(/);
  });

  it('redesign: serves the icons module and the sign-in illustration with the same policy; no inline code', async () => {
    const w = await world();
    const page = await w.built.app.inject({ method: 'GET', url: '/dashboard' });
    // No inline scripts or styles: the CSP forbids them, so the page must not depend on them.
    expect(page.body).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(page.body).not.toMatch(/\sstyle=|<style/);
    const icons = await w.built.app.inject({ method: 'GET', url: '/dashboard/icons.js' });
    expect(icons.statusCode).toBe(200);
    expect(icons.headers['content-type']).toMatch(/javascript/);
    expect(icons.headers['content-security-policy']).toBe(DASHBOARD_CSP);
    expect(icons.body).toContain('ISC License');
    expect(icons.body).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|eval\(/);
    const art = await w.built.app.inject({ method: 'GET', url: '/dashboard/sign-in.svg' });
    expect(art.statusCode).toBe(200);
    expect(art.headers['content-type']).toMatch(/image\/svg\+xml/);
    expect(art.body).not.toMatch(/<script|on\w+=|href=/i);
  });

  it('every API response carries the SIMULATION label and is not cached', async () => {
    const w = await world();
    for (const url of ['/api/me', '/api/sessions', `/api/sessions/${w.sessions.t1}`, '/api/reports/cohort', '/api/scenarios', '/api/audit']) {
      const r = await call(w, 'GET', url, w.tokens.admin);
      expect(r.body.label, url).toBe('SIMULATION');
      expect(r.headers['cache-control']).toBe('no-store');
    }
    expect((await call(w, 'GET', '/api/me')).body.label).toBe('SIMULATION');
  });
});
