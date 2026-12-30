import { afterEach, describe, expect, it } from 'vitest';
import { addToCohort, createCohort, createUser, type AdminContext } from '../../src/admin/commands.js';
import type { Role } from '../../src/store/types.js';
import { sequentialIds, testCallSid } from '../helpers.js';
import { startHarness, TENANT, type Harness } from './harness.js';

/** G6 assignments API: RBAC, tenant isolation, validation, idempotency, audit, completion. */
let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const OTHER = { tenantId: 'other-tenant' };
const SCENARIO = 'kestrel-lane-outage-bridge@1.0.0';
const dueIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

async function world() {
  const h = await startHarness({ DASHBOARD_RATE_LIMIT_PER_MINUTE: '1000' });
  current = h;
  const ids = sequentialIds('adm');
  const ctx = (tenant = TENANT): AdminContext => ({ store: h.repo, tenant, now: () => new Date(), newId: ids });
  const mk = (role: Role, label: string, tenant = TENANT) => createUser(ctx(tenant), { role, label, days: 30 });
  const admin = await mk('tenant_admin', 'admin');
  const trainer = await mk('trainer', 'trainer');
  const lonely = await mk('trainer', 'other-trainer');
  const author = await mk('scenario_author', 'author');
  const traineeUser = await mk('trainee', 'trainee');
  const otherAdmin = await mk('tenant_admin', 'admin-b', OTHER);
  const t1 = await h.repo.getOrCreateTrainee(TENANT, { callerKey: 'k1', newId: 't1', now: new Date().toISOString() });
  const t2 = await h.repo.getOrCreateTrainee(TENANT, { callerKey: 'k2', newId: 't2', now: new Date().toISOString() });
  await h.repo.setUserTrainee(TENANT, traineeUser.user.id, t1.id);
  const cohort = await createCohort(ctx(), 'Ops team');
  await addToCohort(ctx(), { cohortId: cohort.id, trainerUserId: trainer.user.id });
  await addToCohort(ctx(), { cohortId: cohort.id, traineeId: t1.id });
  await addToCohort(ctx(), { cohortId: cohort.id, traineeId: t2.id });
  const call = async (method: 'GET' | 'POST', token: string, payload?: unknown) => {
    const res = await h.built.app.inject({
      method,
      url: '/api/assignments',
      headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
    });
    return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
  };
  const tokens = { admin: admin.token, trainer: trainer.token, lonely: lonely.token, author: author.token, trainee: traineeUser.token, otherAdmin: otherAdmin.token };
  return { h, call, tokens, cohortId: cohort.id, t1: t1.id, t2: t2.id };
}

/** A finished session of a trainee on the scenario, with an outcome record, ended at `endedAt`. */
async function finishedSession(h: Harness, n: number, traineeId: string, endedAt: string, withOutcome = true) {
  const { session } = await h.repo.getOrCreateByCallSid(TENANT, {
    callSid: testCallSid(n),
    newId: `s-${String(n)}`,
    correlationId: `c-${String(n)}`,
    scenarioId: 'kestrel-lane-outage-bridge',
    scenarioVersion: '1.0.0',
    now: new Date().toISOString(),
    traineeId,
  });
  await h.repo.save(TENANT, { ...session, status: 'ENDED', endedAt, endReason: 'scenario_completed', updatedAt: endedAt });
  await h.repo.appendScenarioEvent(TENANT, {
    sessionId: session.id,
    seq: 1,
    type: 'trainee_turn',
    payload: '{}',
    records: withOutcome ? '[{"kind":"outcome","outcomeId":"controlled","outcomeKind":"partial"}]' : '[]',
    stateHash: 'h',
    correlationId: session.correlationId,
    at: endedAt,
  });
}

describe('POST /api/assignments (G6)', () => {
  it('a trainer assigns to their own cohort; a repeat returns the same assignment; one audit entry', async () => {
    const w = await world();
    const body = { cohortId: w.cohortId, scenario: SCENARIO, dueAt: dueIn(7) };
    const first = await w.call('POST', w.tokens.trainer, body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ created: true, assignment: { cohortId: w.cohortId, scenarioId: 'kestrel-lane-outage-bridge', scenarioVersion: '1.0.0' } });
    const again = await w.call('POST', w.tokens.trainer, body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: false, assignment: { id: (first.body.assignment as { id: string }).id } });
    const audit = (await w.h.repo.listAudit(TENANT)).filter((e) => e.action === 'assignment.created');
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor).toMatch(/^user:/);
  });

  it('enforces role and cohort scope server-side; the tenant comes from the token', async () => {
    const w = await world();
    const body = { cohortId: w.cohortId, scenario: SCENARIO, dueAt: dueIn(7) };
    expect((await w.call('POST', w.tokens.trainee, body)).status).toBe(403);
    expect((await w.call('POST', w.tokens.author, body)).status).toBe(403);
    expect((await w.call('GET', w.tokens.author)).status).toBe(403);
    // A trainer outside the cohort, and an admin of another tenant, cannot see the cohort.
    expect((await w.call('POST', w.tokens.lonely, body)).status).toBe(404);
    expect((await w.call('POST', w.tokens.otherAdmin, body)).status).toBe(404);
    expect((await w.call('POST', w.tokens.admin, body)).status).toBe(201);
    expect(await w.h.repo.listAssignments(OTHER)).toEqual([]);
  });

  it('rejects bad input: unpublished scenario, past or far deadline, malformed body', async () => {
    const w = await world();
    const ok = { cohortId: w.cohortId, scenario: SCENARIO, dueAt: dueIn(7) };
    const issues = async (payload: unknown) => {
      const r = await w.call('POST', w.tokens.admin, payload);
      expect(r.status).toBe(400);
      return JSON.stringify(r.body.issues);
    };
    expect(await issues({ ...ok, scenario: 'kestrel-lane-outage-bridge@9.9.9' })).toMatch(/not a published/);
    expect(await issues({ ...ok, dueAt: dueIn(-1) })).toMatch(/future/);
    expect(await issues({ ...ok, dueAt: dueIn(400) })).toMatch(/within 365 days/);
    await issues({ ...ok, scenario: 'no-version' });
    await issues({ ...ok, dueAt: 'tomorrow' });
    await issues({ ...ok, tenantId: 'other-tenant' });
    expect(await w.h.repo.listAssignments(TENANT)).toEqual([]);
  });
});

describe('GET /api/assignments (G6)', () => {
  it('counts a trainee as complete only for a finished session with an outcome before the deadline', async () => {
    const w = await world();
    const dueAt = dueIn(7);
    await w.call('POST', w.tokens.trainer, { cohortId: w.cohortId, scenario: SCENARIO, dueAt });
    await finishedSession(w.h, 1, w.t1, new Date().toISOString());
    // t2: one session without an outcome, one that ended after the deadline.
    await finishedSession(w.h, 2, w.t2, new Date().toISOString(), false);
    await finishedSession(w.h, 3, w.t2, new Date(Date.parse(dueAt) + 60_000).toISOString());

    const list = await w.call('GET', w.tokens.trainer);
    expect(list.status).toBe(200);
    const [a] = list.body.assignments as { open: boolean; traineeCount: number; completedCount: number; trainees: { traineeId: string; completed: boolean; sessionId?: string }[] }[];
    expect(a).toMatchObject({ open: true, traineeCount: 2, completedCount: 1 });
    expect(a?.trainees).toEqual([
      expect.objectContaining({ traineeId: 't1', completed: true, sessionId: 's-1' }),
      expect.objectContaining({ traineeId: 't2', completed: false }),
    ]);
  });

  it('trainees see only their own progress; others see nothing outside their scope', async () => {
    const w = await world();
    await w.call('POST', w.tokens.admin, { cohortId: w.cohortId, scenario: SCENARIO, dueAt: dueIn(7) });
    const mine = await w.call('GET', w.tokens.trainee);
    const [a] = mine.body.assignments as { trainees: { traineeId: string }[] }[];
    expect(a?.trainees.map((t) => t.traineeId)).toEqual(['t1']);
    expect((await w.call('GET', w.tokens.lonely)).body.assignments).toEqual([]);
    expect((await w.call('GET', w.tokens.otherAdmin)).body.assignments).toEqual([]);
  });
});
