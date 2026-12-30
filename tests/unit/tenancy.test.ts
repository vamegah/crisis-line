import { describe, expect, it } from 'vitest';
import {
  createCohort,
  createTenant,
  listTenants,
  mapNumber,
  maskNumber,
  setTenantSettings,
  unmapNumber,
  type AdminContext,
} from '../../src/admin/commands.js';
import { RetentionService } from '../../src/privacy/retention.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { TenantDirectory } from '../../src/tenancy/directory.js';
import { FakeTimers, LogSink, makeConfig, makeLogger, makeRegistry, PUBLISHED_SCENARIOS, sequentialIds } from '../helpers.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const DEFAULT_MENU = [{ id: 'harbor-freight-ransomware', version: '1.0.0', title: 'Harbor' }];

function directory(repo: InMemorySessionRepository, env: Record<string, string> = {}, sink = new LogSink()) {
  return new TenantDirectory({
    store: repo,
    config: makeConfig(env),
    registry: makeRegistry(),
    publishedScenarios: new Set(PUBLISHED_SCENARIOS),
    defaultMenu: DEFAULT_MENU,
    logger: makeLogger(sink),
  });
}
const admin = (repo: InMemorySessionRepository, tenantId: string): AdminContext => ({ store: repo, tenant: { tenantId }, now: () => NOW, newId: sequentialIds(tenantId) });

describe('tenant directory (G10, decision 0011)', () => {
  it('maps the dialed number to a tenant; unmapped or non-E.164 numbers use the default tenant', async () => {
    const repo = new InMemorySessionRepository();
    await repo.mapNumber({ number: '+12065550111', tenantId: 'b-org', createdAt: NOW.toISOString() });
    const d = directory(repo);
    expect(await d.forNumber('+12065550111')).toEqual({ tenantId: 'b-org' });
    expect(await d.forNumber('+12065550199')).toEqual({ tenantId: 'demo-tenant' });
    expect(await d.forNumber('client:alice')).toEqual({ tenantId: 'demo-tenant' });
    expect(await d.forNumber(undefined)).toEqual({ tenantId: 'demo-tenant' });
  });

  it('uses environment values for unset settings; the env auto-enroll cohort applies to the default tenant only', async () => {
    const repo = new InMemorySessionRepository();
    await repo.createTenant({ id: 'b-org', name: 'B', settings: { transcriptRetentionDays: 7, maxConcurrentCalls: 2 }, createdAt: '', updatedAt: '' });
    const d = directory(repo, { AUTO_ENROLL_COHORT_ID: 'cohort-default', MAX_CONCURRENT_CALLS_PER_CALLER: '3' });
    const b = await d.settings({ tenantId: 'b-org' });
    expect(b.retention).toEqual({ transcriptDays: 7, auditDays: 90, scoreDays: 365 });
    expect(b.callLimits).toEqual({ perTenant: 2, perCaller: 3 });
    expect(b.autoEnrollCohortId).toBeUndefined();
    expect(b.menu).toEqual(DEFAULT_MENU);
    expect(b.assignable).toBeUndefined();
    const dflt = await d.settings({ tenantId: 'demo-tenant' });
    expect(dflt.autoEnrollCohortId).toBe('cohort-default');
    expect(dflt.retention).toEqual({ transcriptDays: 30, auditDays: 90, scoreDays: 365 });
    expect((await d.all()).map((t) => t.tenantId)).toEqual(['b-org', 'demo-tenant']);
  });

  it('a tenant menu skips entries that are no longer published, with a warning, and restricts assignments', async () => {
    const repo = new InMemorySessionRepository();
    const sink = new LogSink();
    await repo.createTenant({
      id: 'b-org',
      name: 'B',
      settings: { scenarioMenu: ['kestrel-lane-outage-bridge@1.0.0', 'harbor-freight-ransomware@9.9.9', 'cobalt-ridge-billing-dispute@1.0.0'] },
      createdAt: '',
      updatedAt: '',
    });
    const s = await directory(repo, {}, sink).settings({ tenantId: 'b-org' });
    expect(s.menu.map((m) => `${m.id}@${m.version}`)).toEqual(['kestrel-lane-outage-bridge@1.0.0', 'cobalt-ridge-billing-dispute@1.0.0']);
    expect([...(s.assignable ?? [])]).toEqual(['kestrel-lane-outage-bridge@1.0.0', 'cobalt-ridge-billing-dispute@1.0.0']);
    expect(sink.text).toMatch(/harbor-freight-ransomware@9\.9\.9.*not published|not published.*harbor-freight-ransomware@9\.9\.9/);
  });

  it('purges every tenant with its own retention days and audits each', async () => {
    const repo = new InMemorySessionRepository();
    await repo.createTenant({ id: 'b-org', name: 'B', settings: { transcriptRetentionDays: 1 }, createdAt: '', updatedAt: '' });
    const d = directory(repo);
    const old = new Date(NOW.getTime() - 3 * 86_400_000).toISOString();
    for (const tenantId of ['b-org', 'demo-tenant']) {
      await repo.appendTranscript({ tenantId }, { sessionId: 's', turnId: 'T1', speaker: 'trainee', characterId: undefined, text: 'x', at: old });
    }
    const svc = new RetentionService({ repo, clock: { now: () => NOW }, logger: makeLogger(new LogSink()), policyFor: async (ctx) => (await d.settings(ctx)).retention });
    const timers = new FakeTimers();
    const stop = svc.scheduleAll(() => d.all(), timers, 1000);
    await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(await repo.listTranscript({ tenantId: 'b-org' }, 's')).toEqual([]);
    expect(await repo.listTranscript({ tenantId: 'demo-tenant' }, 's')).toHaveLength(1);
    for (const tenantId of ['b-org', 'demo-tenant']) {
      expect((await repo.listAudit({ tenantId })).map((e) => e.action)).toEqual(['retention.purge']);
    }
  });
});

describe('tenant admin commands (G10)', () => {
  it('creates a tenant with a valid id once', async () => {
    const repo = new InMemorySessionRepository();
    await createTenant(admin(repo, 'b-org'), 'B Org');
    await expect(createTenant(admin(repo, 'b-org'), 'Again')).rejects.toThrow(/duplicate/);
    await expect(createTenant(admin(repo, 'Bad_ID'), 'x')).rejects.toThrow(/tenant id/);
    expect((await repo.listAudit({ tenantId: 'b-org' })).map((e) => e.action)).toEqual(['tenant.created']);
  });

  it('sets and clears settings, checks the menu and the cohort, and audits keys only', async () => {
    const repo = new InMemorySessionRepository();
    const a = admin(repo, 'b-org');
    await expect(setTenantSettings(a, { set: {}, clear: [], checkMenu: () => [] })).rejects.toThrow(/unknown tenant/);
    await createTenant(a, 'B');
    const ok = () => [];
    let r = await setTenantSettings(a, { set: { transcriptRetentionDays: 7, maxConcurrentCalls: 2 }, clear: [], checkMenu: ok });
    expect(r.settings).toEqual({ transcriptRetentionDays: 7, maxConcurrentCalls: 2 });
    r = await setTenantSettings(a, { set: { auditRetentionDays: 30 }, clear: ['maxConcurrentCalls'], checkMenu: ok });
    expect(r.settings).toEqual({ transcriptRetentionDays: 7, auditRetentionDays: 30 });
    await expect(setTenantSettings(a, { set: { transcriptRetentionDays: 0 }, clear: [], checkMenu: ok })).rejects.toThrow();
    await expect(setTenantSettings(a, { set: { scenarioMenu: ['x@1.0.0'] }, clear: [], checkMenu: () => ['scenario x@1.0.0 is not published'] })).rejects.toThrow(/not published/);
    await expect(setTenantSettings(a, { set: { autoEnrollCohortId: 'cohort-elsewhere' }, clear: [], checkMenu: ok })).rejects.toThrow(/cohort of this tenant/);
    const cohort = await createCohort(a, 'B team');
    expect((await setTenantSettings(a, { set: { autoEnrollCohortId: cohort.id }, clear: [], checkMenu: ok })).settings.autoEnrollCohortId).toBe(cohort.id);
    expect((await repo.getTenant('b-org'))?.settings).toEqual({ transcriptRetentionDays: 7, auditRetentionDays: 30, autoEnrollCohortId: cohort.id });
    const changes = (await repo.listAudit({ tenantId: 'b-org' })).filter((e) => e.action === 'tenant.settings_changed');
    expect(changes).toHaveLength(3);
    expect(changes[1]?.details).toBe(JSON.stringify({ set: ['auditRetentionDays'], clear: ['maxConcurrentCalls'] }));
  });

  it('maps numbers only to existing tenants, masks them in the audit, and unmaps only its own', async () => {
    const repo = new InMemorySessionRepository();
    const b = admin(repo, 'b-org');
    await expect(mapNumber(b, { number: '+12065550111', defaultTenantId: 'demo-tenant' })).rejects.toThrow(/unknown tenant/);
    await createTenant(b, 'B');
    await expect(mapNumber(b, { number: '2065550111', defaultTenantId: 'demo-tenant' })).rejects.toThrow(/E\.164/);
    await mapNumber(b, { number: '+12065550111', defaultTenantId: 'demo-tenant' });
    // The default tenant needs no row.
    await mapNumber(admin(repo, 'demo-tenant'), { number: '+12065550112', defaultTenantId: 'demo-tenant' });
    const audit = JSON.stringify(await repo.listAudit({ tenantId: 'b-org' }));
    expect(audit).not.toContain('+12065550111');
    expect(audit).toContain(maskNumber('+12065550111'));
    expect(maskNumber('+12065550111')).toBe('********0111');
    expect(await unmapNumber(admin(repo, 'demo-tenant'), '+12065550111')).toBe(false);
    expect(await repo.findTenantForNumber('+12065550111')).toBe('b-org');
    expect(await unmapNumber(b, '+12065550111')).toBe(true);
    expect((await listTenants(b)).map((t) => [t.id, t.numbers])).toEqual([['b-org', []]]);
  });
});
