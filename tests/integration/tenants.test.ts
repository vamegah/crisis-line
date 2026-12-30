import { afterEach, describe, expect, it } from 'vitest';
import { createCohort, createUser, setPin, type AdminContext } from '../../src/admin/commands.js';
import type { TenantSettings } from '../../src/store/types.js';
import { sequentialIds, testCallSid, waitFor } from '../helpers.js';
import { closed, connect, Inbox, postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

/** G10 multi-tenancy through the real webhook, WebSocket and API (decision 0011). */
let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const B = { tenantId: 'b-org' };
const B_NUMBER = '+12065550111';
const DEFAULT_NUMBER = '+12065550199';
const CALLER = '+12065550142';
const MENU = 'harbor-freight-ransomware@1.0.0,cobalt-ridge-billing-dispute@1.0.0';

async function start(settings: TenantSettings = {}, env: Record<string, string> = {}): Promise<Harness> {
  const h = await startHarness({ RATE_LIMIT_PER_MINUTE: '1000', DASHBOARD_RATE_LIMIT_PER_MINUTE: '1000', ...env });
  current = h;
  const now = new Date().toISOString();
  await h.repo.createTenant({ id: B.tenantId, name: 'B Org', settings, createdAt: now, updatedAt: now });
  await h.repo.mapNumber({ number: B_NUMBER, tenantId: B.tenantId, createdAt: now });
  return h;
}
const call = (n: number, to: string, from = CALLER) => ({ ...voiceBody(testCallSid(n), from), To: to });
const ids = sequentialIds('adm');
const admin = (h: Harness, tenant = TENANT): AdminContext => ({ store: h.repo, tenant, now: () => new Date(), newId: ids });

describe('tenant of a call (G10)', () => {
  it('a mapped number starts the call in its tenant; other numbers use the default tenant', async () => {
    const h = await start();
    await postSigned(h, '/voice', call(1, B_NUMBER));
    await postSigned(h, '/voice', call(2, DEFAULT_NUMBER));
    expect((await h.repo.findByCallSid(B, testCallSid(1)))?.tenantId).toBe('b-org');
    expect(await h.repo.findByCallSid(TENANT, testCallSid(1))).toBeUndefined();
    expect((await h.repo.findByCallSid(TENANT, testCallSid(2)))?.tenantId).toBe('demo-tenant');
    expect(await h.repo.findByCallSid(B, testCallSid(2))).toBeUndefined();
  });

  it('the same phone is a different trainee in each tenant', async () => {
    const h = await start();
    await postSigned(h, '/voice', call(1, B_NUMBER));
    await postSigned(h, '/voice', call(2, DEFAULT_NUMBER));
    const inB = (await h.repo.findByCallSid(B, testCallSid(1)))?.traineeId;
    const inDefault = (await h.repo.findByCallSid(TENANT, testCallSid(2)))?.traineeId;
    expect(inB).toBeDefined();
    expect(inDefault).toBeDefined();
    expect(inB).not.toBe(inDefault);
    expect(await h.repo.findTrainee(TENANT, inB ?? '')).toBeUndefined();
  });

  it('later callbacks find the tenant from the call, not the number; a remap mid-call changes nothing', async () => {
    const h = await start({ scenarioMenu: MENU.split(',') });
    const first = await postSigned(h, '/voice', call(1, B_NUMBER));
    expect(first.body).toContain('/voice/menu?attempt=1');
    // The number moves to the default tenant while the call is in its menu.
    await h.repo.mapNumber({ number: B_NUMBER, tenantId: TENANT.tenantId, createdAt: new Date().toISOString() });
    await postSigned(h, '/voice/menu?attempt=1', { ...call(1, B_NUMBER), Digits: '2' });
    const s = await h.repo.findByCallSid(B, testCallSid(1));
    expect(s?.scenarioId).toBe('cobalt-ridge-billing-dispute');
    // A repeated voice webhook keeps the call in its tenant too.
    await postSigned(h, '/voice', call(1, B_NUMBER));
    expect(await h.repo.findByCallSid(TENANT, testCallSid(1))).toBeUndefined();
  });

  it('a callback or connect action for an unknown call creates nothing', async () => {
    const h = await start();
    const menu = await postSigned(h, '/voice/menu?attempt=1', { ...call(9, B_NUMBER), Digits: '1' });
    expect(menu.body).toContain('unavailable');
    const action = await postSigned(h, '/voice/action', { ...call(9, B_NUMBER), SessionStatus: 'ended' });
    expect(action.body).toContain('<Hangup/>');
    expect(await h.repo.findTenantForCall(testCallSid(9))).toBeUndefined();
  });

  it('the Relay WebSocket attaches the session in the call tenant, and closes for an unknown call', async () => {
    const h = await start();
    await postSigned(h, '/voice', call(1, B_NUMBER));
    const ws = new Inbox(await connect(h));
    ws.send({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) });
    await waitFor(async () => (await h.repo.findByCallSid(B, testCallSid(1)))?.status === 'ACTIVE');
    ws.ws.close(1000);
    await closed(ws.ws);

    const stray = new Inbox(await connect(h));
    const code = closed(stray.ws);
    stray.send({ type: 'setup', sessionId: 'VX2', callSid: testCallSid(5) });
    expect(await code).toBe(1008);
    expect(await h.repo.findTenantForCall(testCallSid(5))).toBeUndefined();
  });

  it('a PIN works only in its own tenant', async () => {
    const h = await start({}, { PIN_ENTRY_ENABLED: 'true' });
    const t = await h.repo.getOrCreateTrainee(B, { callerKey: 'k-b', newId: 'trainee-b', now: new Date().toISOString() });
    const { pin } = await setPin(admin(h, B), { traineeId: t.id });
    await postSigned(h, '/voice', call(1, DEFAULT_NUMBER));
    await postSigned(h, '/voice/pin?attempt=1', { ...call(1, DEFAULT_NUMBER), Digits: pin });
    expect((await h.repo.findByCallSid(TENANT, testCallSid(1)))?.traineeId).toBeUndefined();
    await postSigned(h, '/voice', call(2, B_NUMBER));
    await postSigned(h, '/voice/pin?attempt=1', { ...call(2, B_NUMBER), Digits: pin });
    expect((await h.repo.findByCallSid(B, testCallSid(2)))?.traineeId).toBe('trainee-b');
  });
});

describe('per-tenant settings on calls (G10)', () => {
  it('call limits apply per tenant', async () => {
    const h = await start({ maxConcurrentCalls: 1 }, { MAX_CONCURRENT_CALLS_PER_CALLER: '10' });
    expect((await postSigned(h, '/voice', call(1, B_NUMBER))).body).toContain('<ConversationRelay');
    expect((await postSigned(h, '/voice', call(2, B_NUMBER, '+12065550143'))).body).toContain('busy');
    // The default tenant (env limit 10) is not affected.
    expect((await postSigned(h, '/voice', call(3, DEFAULT_NUMBER, '+12065550144'))).body).toContain('<ConversationRelay');
  });

  it('each tenant plays its own menu', async () => {
    const h = await start({ scenarioMenu: ['kestrel-lane-outage-bridge@1.0.0', 'brightline-contaminated-batch@1.0.0'] });
    const b = await postSigned(h, '/voice', call(1, B_NUMBER));
    expect(b.body).toContain('Press 1 for Kestrel Lane Logistics');
    expect(b.body).toContain('Press 2 for Brightline Components');
    const dflt = await postSigned(h, '/voice', call(2, DEFAULT_NUMBER, '+12065550143'));
    expect(dflt.body).not.toContain('<Gather');
  });

  it('auto-enrolls into the tenant cohort only', async () => {
    const h = await start();
    const cohort = await createCohort(admin(h, B), 'B callers');
    await h.repo.updateTenantSettings(B.tenantId, { autoEnrollCohortId: cohort.id }, new Date().toISOString());
    await postSigned(h, '/voice', call(1, B_NUMBER));
    const traineeId = (await h.repo.findByCallSid(B, testCallSid(1)))?.traineeId;
    expect((await h.repo.listCohortMembers(B, cohort.id)).map((m) => m.memberId)).toEqual([traineeId]);
    await postSigned(h, '/voice', call(2, DEFAULT_NUMBER, '+12065550143'));
    expect((await h.repo.listCohortMembers(B, cohort.id))).toHaveLength(1);
  });
});

describe('tenant settings in the API (G10)', () => {
  async function api(h: Harness, method: 'GET' | 'POST', url: string, token: string, payload?: unknown) {
    const res = await h.built.app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
    });
    return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
  }

  it('a tenant admin sees only their own tenant, settings and numbers; other roles are denied', async () => {
    const h = await start({ transcriptRetentionDays: 7 });
    const bAdmin = await createUser(admin(h, B), { role: 'tenant_admin', label: 'b-admin', days: 1 });
    const dAdmin = await createUser(admin(h), { role: 'tenant_admin', label: 'd-admin', days: 1 });
    const trainer = await createUser(admin(h, B), { role: 'trainer', label: 'b-trainer', days: 1 });
    const mine = await api(h, 'GET', '/api/tenant', bAdmin.token);
    expect(mine.status).toBe(200);
    expect(mine.body.tenant).toMatchObject({
      id: 'b-org',
      name: 'B Org',
      configured: { transcriptRetentionDays: 7 },
      effective: { retention: { transcriptDays: 7, auditDays: 90, scoreDays: 365 } },
      numbers: [B_NUMBER],
    });
    const other = await api(h, 'GET', '/api/tenant', dAdmin.token);
    expect(other.body.tenant).toMatchObject({ id: 'demo-tenant', numbers: [] });
    expect(JSON.stringify(other.body)).not.toContain(B_NUMBER);
    expect((await api(h, 'GET', '/api/tenant', trainer.token)).status).toBe(403);
  });

  it('assignments are limited to the tenant menu when it has one', async () => {
    const h = await start({ scenarioMenu: ['kestrel-lane-outage-bridge@1.0.0'] });
    const bAdmin = await createUser(admin(h, B), { role: 'tenant_admin', label: 'b-admin', days: 1 });
    const cohort = await createCohort(admin(h, B), 'B team');
    const dueAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const refused = await api(h, 'POST', '/api/assignments', bAdmin.token, { cohortId: cohort.id, scenario: 'cobalt-ridge-billing-dispute@1.0.0', dueAt });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body.issues)).toMatch(/not enabled for this tenant/);
    const ok = await api(h, 'POST', '/api/assignments', bAdmin.token, { cohortId: cohort.id, scenario: 'kestrel-lane-outage-bridge@1.0.0', dueAt });
    expect(ok.status).toBe(201);
  });

  it('metrics count active calls of the caller tenant only', async () => {
    const h = await start();
    const bAdmin = await createUser(admin(h, B), { role: 'tenant_admin', label: 'b-admin', days: 1 });
    const dAdmin = await createUser(admin(h), { role: 'tenant_admin', label: 'd-admin', days: 1 });
    await postSigned(h, '/voice', call(1, B_NUMBER));
    expect((await api(h, 'GET', '/api/metrics', bAdmin.token)).body.activeCalls).toBe(1);
    expect((await api(h, 'GET', '/api/metrics', dAdmin.token)).body.activeCalls).toBe(0);
  });
});
