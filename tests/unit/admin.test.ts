import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closePgStores, openPgStore } from '../pg.js';
import { authenticate, bearerToken, hashToken, newToken } from '../../src/admin/auth.js';
import { addToCohort, createCohort, createUser, linkTrainee, parseRole, type AdminContext } from '../../src/admin/commands.js';
import { can, inScope, ROLE_PERMISSIONS, traineeScope } from '../../src/admin/rbac.js';
import { callerKey } from '../../src/privacy/trainee-key.js';
import {
  DEFAULT_CONTENT_DIRS,
  publishRubric,
  publishScenario,
  readLock,
  verifyContentLock,
  type ContentDirs,
} from '../../src/scenarios/content-lock.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import type { Store } from '../../src/store/types.js';
import { DEMO_SCENARIO, FakeClock, PUBLISHED_SCENARIOS, sequentialIds, TEST_TRAINEE_SECRET, testCallSid } from '../helpers.js';

const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };

const sqliteStores: SqliteStore[] = [];
afterEach(closePgStores);
afterEach(() => {
  for (const s of sqliteStores.splice(0)) s.close();
});
const factories: [string, () => Store | Promise<Store>][] = [
  ['in-memory', () => new InMemorySessionRepository()],
  [
    'sqlite',
    () => {
      const s = new SqliteStore(':memory:');
      sqliteStores.push(s);
      return s;
    },
  ],
  // G12: the PostgreSQL store on pg-mem, or on real PostgreSQL with DATABASE_URL_TEST.
  ['postgres', async () => (await openPgStore()).store],
];

function adminCtx(store: Store, clock = new FakeClock(), tenant = A): AdminContext {
  return { store, tenant, now: () => clock.now(), newId: sequentialIds(tenant.tenantId) };
}

describe('tokens (P7.1)', () => {
  it('are random, prefixed, and stored only as a hash', () => {
    const a = newToken();
    expect(a).toMatch(/^cl_[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(a);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).not.toContain(a.slice(3));
  });

  it.each([
    [undefined, undefined],
    ['Basic abc', undefined],
    ['Bearer short', undefined],
    ['Bearer cl_aaaaaaaaaaaaaaaaaaaaaaaa', 'cl_aaaaaaaaaaaaaaaaaaaaaaaa'],
    ['Bearer has spaces in it here', undefined],
  ])('parses %s', (header, token) => {
    expect(bearerToken(header)).toBe(token);
  });

  it.each(factories)('authenticate checks expiry, revocation and that the user still exists (%s)', async (_n, make) => {
    const store = await make();
    const clock = new FakeClock();
    const a = adminCtx(store, clock);
    const { token, tokenId, user } = await createUser(a, { role: 'trainer', label: 'trainer-1', days: 1 });
    const record = await store.findTokenByHash(hashToken(token));
    expect(record?.hash).not.toBe(token);
    expect(await authenticate(store, clock, `Bearer ${token}`)).toEqual({ tenant: A, userId: user.id, role: 'trainer', traineeId: undefined });
    clock.advance(24 * 60 * 60 * 1000);
    expect(await authenticate(store, clock, `Bearer ${token}`)).toBeUndefined();
    const fresh = await createUser(a, { role: 'trainee', label: 'trainee-1', days: 5 });
    await store.revokeToken(A, fresh.tokenId, clock.now().toISOString());
    expect(await authenticate(store, clock, `Bearer ${fresh.token}`)).toBeUndefined();
    expect(await store.revokeToken(B, tokenId, clock.now().toISOString())).toBe(false);
  });
});

describe('role permissions (P7.1, AC9.4)', () => {
  it('matches the approved matrix', () => {
    expect(ROLE_PERMISSIONS.trainee).toEqual(['sessions.read', 'reports.trainee', 'assignments.read']);
    expect(ROLE_PERMISSIONS.scenario_author).not.toContain('sessions.read');
    // G6: trainees read their own assignments; only trainers and admins create them.
    expect(ROLE_PERMISSIONS.trainee).not.toContain('assignments.create');
    expect(ROLE_PERMISSIONS.scenario_author.filter((x) => x.startsWith('assignments.'))).toEqual([]);
    expect(ROLE_PERMISSIONS.trainer).not.toContain('scenarios.read');
    expect(ROLE_PERMISSIONS.trainer).not.toContain('trainees.delete');
    const p = { tenant: A, userId: 'u', role: 'trainee' as const, traineeId: 't' };
    expect(can(p, 'sessions.read')).toBe(true);
    expect(can(p, 'audit.read')).toBe(false);
  });

  it('sessions without a trainee are visible to tenant admins only', async () => {
    const store = new InMemorySessionRepository();
    for (const role of ['trainee', 'trainer', 'scenario_author'] as const) {
      expect(inScope(await traineeScope(store, { tenant: A, userId: 'u', role, traineeId: undefined }), undefined)).toBe(false);
    }
    expect(inScope(await traineeScope(store, { tenant: A, userId: 'u', role: 'tenant_admin', traineeId: undefined }), undefined)).toBe(true);
  });
});

describe('admin commands (P7.1, decision 0006)', () => {
  it('links a trainee user to the same trainee record that calls use, without storing the number', async () => {
    const store = new InMemorySessionRepository();
    const a = adminCtx(store);
    const key = callerKey(TEST_TRAINEE_SECRET, '+12065550142') ?? '';
    const fromCall = await store.getOrCreateTrainee(A, { callerKey: key, newId: 'trainee-from-call', now: a.now().toISOString() });
    const { user } = await createUser(a, { role: 'trainee', label: 'trainee-1', days: 30 });
    const linked = await linkTrainee(a, { userId: user.id, phone: '+1 206 555 0142', secret: TEST_TRAINEE_SECRET });
    expect(linked.traineeId).toBe(fromCall.id);
    expect((await store.findUser(A, user.id))?.traineeId).toBe(fromCall.id);
    expect(JSON.stringify(await store.listAudit(A))).not.toContain('5550142');
  });

  it('refuses bad input', async () => {
    const store = new InMemorySessionRepository();
    const a = adminCtx(store);
    const { user: trainer } = await createUser(a, { role: 'trainer', label: 'trainer-1', days: 30 });
    await expect(linkTrainee(a, { userId: trainer.id, phone: '+12065550142', secret: TEST_TRAINEE_SECRET })).rejects.toThrow(/trainee role/);
    const { user: trainee } = await createUser(a, { role: 'trainee', label: 'trainee-1', days: 30 });
    await expect(linkTrainee(a, { userId: trainee.id, phone: '+12065550142', secret: undefined })).rejects.toThrow(/TRAINEE_KEY_SECRET/);
    await expect(linkTrainee(a, { userId: trainee.id, phone: 'call me', secret: TEST_TRAINEE_SECRET })).rejects.toThrow(/E.164/);
    const cohort = await createCohort(a, 'Team');
    await expect(addToCohort(a, { cohortId: cohort.id, trainerUserId: trainee.id })).rejects.toThrow(/trainer role/);
    await expect(addToCohort(a, { cohortId: cohort.id, traineeUserId: trainee.id })).rejects.toThrow(/linked/);
    await expect(addToCohort(a, { cohortId: cohort.id, traineeId: 'nobody' })).rejects.toThrow(/unknown trainee/);
    expect(() => parseRole('superuser')).toThrow(/role must be one of/);
    await expect(createUser(a, { role: 'trainer', label: ' ', days: 30 })).rejects.toThrow(/label/);
  });
});

describe.each(factories)('access store contract: %s (P7.1, AC9.5)', (_name, make) => {
  it('isolates users, tokens and cohorts by tenant', async () => {
    const store = await make();
    const a = adminCtx(store);
    const { user, token } = await createUser(a, { role: 'trainer', label: 'trainer-1', days: 30 });
    expect(await store.findUser(B, user.id)).toBeUndefined();
    expect(await store.listUsers(B)).toEqual([]);
    expect((await store.findTokenByHash(hashToken(token)))?.tenantId).toBe('tenant-a');
    const cohort = await createCohort(a, 'Team');
    expect(await store.listCohorts(B)).toEqual([]);
    await expect(store.addCohortMember(B, { cohortId: cohort.id, kind: 'trainer', memberId: user.id })).rejects.toThrow(/unknown cohort/);
  });

  it('resolves cohort trainees for a trainer and cleans up on trainee deletion', async () => {
    const store = await make();
    const a = adminCtx(store);
    const { user: trainer } = await createUser(a, { role: 'trainer', label: 'trainer-1', days: 30 });
    const { user: traineeUser } = await createUser(a, { role: 'trainee', label: 'trainee-1', days: 30 });
    for (const t of ['t1', 't2', 't3']) await store.getOrCreateTrainee(A, { callerKey: `k-${t}`, newId: t, now: a.now().toISOString() });
    await store.setUserTrainee(A, traineeUser.id, 't1');
    const c1 = await createCohort(a, 'One');
    const c2 = await createCohort(a, 'Two');
    await addToCohort(a, { cohortId: c1.id, trainerUserId: trainer.id });
    await addToCohort(a, { cohortId: c1.id, traineeUserId: traineeUser.id });
    await addToCohort(a, { cohortId: c1.id, traineeId: 't2' });
    await addToCohort(a, { cohortId: c1.id, traineeId: 't2' }); // duplicate is ignored
    await addToCohort(a, { cohortId: c2.id, traineeId: 't3' });
    expect(await store.traineeIdsForTrainer(A, trainer.id)).toEqual(['t1', 't2']);
    expect(await store.traineeIdsForTrainer(B, trainer.id)).toEqual([]);
    expect(await store.listCohortMembers(A, c1.id)).toHaveLength(3);

    await store.deleteTrainee(A, 't1');
    expect(await store.traineeIdsForTrainer(A, trainer.id)).toEqual(['t2']);
    expect((await store.findUser(A, traineeUser.id))?.traineeId).toBeUndefined();
  });

  it('lists sessions of the tenant only, newest first', async () => {
    const store = await make();
    const mk = (n: number, now: string, ctx = A) =>
      store.getOrCreateByCallSid(ctx, {
        callSid: testCallSid(n),
        newId: `s-${String(n)}`,
        correlationId: `c-${String(n)}`,
        scenarioId: DEMO_SCENARIO.id,
        scenarioVersion: DEMO_SCENARIO.version,
        now,
      });
    await mk(1, '2026-12-29T10:00:00.000Z');
    await mk(2, '2026-12-29T11:00:00.000Z');
    await mk(3, '2026-12-29T12:00:00.000Z', B);
    expect((await store.listSessions(A)).map((s) => s.id)).toEqual(['s-2', 's-1']);
    expect((await store.listSessions(B)).map((s) => s.id)).toEqual(['s-3']);
  });
});

describe('published content lock (P7.3, AC9.7)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function copyRepoContent(): ContentDirs {
    dir = mkdtempSync(join(tmpdir(), 'crisisline-lock-'));
    const dirs: ContentDirs = { root: dir, scenarios: join(dir, 'scenarios'), characters: join(dir, 'characters'), rubrics: join(dir, 'rubrics') };
    cpSync(DEFAULT_CONTENT_DIRS.scenarios, dirs.scenarios, { recursive: true });
    cpSync(DEFAULT_CONTENT_DIRS.characters, dirs.characters, { recursive: true });
    cpSync(DEFAULT_CONTENT_DIRS.rubrics, dirs.rubrics, { recursive: true });
    cpSync(join(DEFAULT_CONTENT_DIRS.root, 'content.lock.json'), join(dir, 'content.lock.json'));
    return dirs;
  }

  it('the repository lock matches the published files', () => {
    const lock = readLock();
    expect(verifyContentLock(lock)).toEqual([]);
    expect(Object.keys(lock.scenarios)).toEqual([...PUBLISHED_SCENARIOS]);
    expect(Object.keys(lock.personas).sort()).toEqual([
      'dale-pruitt.json',
      'dale-pruitt@1.1.0.json',
      'dana-whitfield.json',
      'gus-ferreira.json',
      'helena-cruz.json',
      'mara-voss.json',
      'mara-voss@1.1.0.json',
      'marcus-reed.json',
      'owen-marsh.json',
      'renee-holloway.json',
    ]);
    expect(Object.keys(lock.rubrics)).toEqual([
      'customer-deescalation@1.0.0',
      'incident-command@1.0.0',
      'negotiation-core@1.0.0',
      'negotiation-core@1.1.0',
      'supplier-crisis@1.0.0',
    ]);
  });

  it('fails when a published scenario, persona or rubric is edited in place, but not for reformatting', () => {
    const dirs = copyRepoContent();
    const file = join(dirs.scenarios, 'harbor-freight-ransomware', '1.0.0.json');
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify(raw)); // reformatted only
    expect(verifyContentLock(readLock(dirs), dirs)).toEqual([]);
    writeFileSync(file, JSON.stringify({ ...raw, title: 'Edited in place' }));
    const persona = join(dirs.characters, 'mara-voss.json');
    writeFileSync(persona, JSON.stringify({ ...(JSON.parse(readFileSync(persona, 'utf8')) as object), name: 'Changed' }));
    rmSync(join(dirs.rubrics, 'negotiation-core', '1.0.0.json'));
    const issues = verifyContentLock(readLock(dirs), dirs);
    expect(issues).toEqual([
      'published scenario harbor-freight-ransomware@1.0.0 was changed in place; create a new version instead',
      'published persona mara-voss.json was changed in place; create a new version instead',
      'published rubric negotiation-core@1.0.0 is missing',
    ]);
    expect(() => publishScenario(readLock(dirs), 'harbor-freight-ransomware@1.0.0', dirs)).toThrow(/already published with different content/);
  });

  it('publishes a new version alongside the old one', () => {
    const dirs = copyRepoContent();
    const raw = JSON.parse(readFileSync(join(dirs.scenarios, 'harbor-freight-ransomware', '1.0.0.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(dirs.scenarios, 'harbor-freight-ransomware', '1.1.0.json'), JSON.stringify({ ...raw, version: '1.1.0' }));
    const lock = publishScenario(readLock(dirs), 'harbor-freight-ransomware@1.1.0', dirs);
    expect(Object.keys(lock.scenarios).sort()).toEqual([...PUBLISHED_SCENARIOS]);
    expect(() => publishRubric(lock, 'nope@1.0.0', dirs)).toThrow(/not found/);
  });
});
