import { afterEach, describe, expect, it } from 'vitest';
import { closePgStores, openPgStore } from '../pg.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import { DuplicatePinCodeError, type AssignmentRecord, type Store, type TraineePinRecord } from '../../src/store/types.js';
import { DEMO_SCENARIO, testCallSid } from '../helpers.js';

/** G6/G13 store contract, identical for both stores. */
const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };
const NOW = '2026-12-30T12:00:00.000Z';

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

const pin = (traineeId: string, code: string): TraineePinRecord => ({ traineeId, code, hash: 'h', salt: 's', params: 'p', createdAt: NOW });
const assignment = (id: string, over: Partial<AssignmentRecord> = {}): AssignmentRecord => ({
  id,
  cohortId: 'cohort-1',
  scenarioId: 'kestrel-lane-outage-bridge',
  scenarioVersion: '1.0.0',
  dueAt: '2027-01-10T00:00:00.000Z',
  createdBy: 'user:u1',
  createdAt: NOW,
  ...over,
});

describe.each(factories)('G6/G13 store contract: %s', (_name, make) => {
  async function created(store: Store) {
    const { session } = await store.getOrCreateByCallSid(A, {
      callSid: testCallSid(1),
      newId: 's-1',
      correlationId: 'c-1',
      scenarioId: DEMO_SCENARIO.id,
      scenarioVersion: DEMO_SCENARIO.version,
      now: NOW,
    });
    return session;
  }

  it('sets scenario and trainee during setup only while CREATED; save never changes them', async () => {
    const store = await make();
    const s = await created(store);
    const setup = { scenarioId: 'kestrel-lane-outage-bridge', scenarioVersion: '1.0.0', traineeId: 't-1' };
    expect(await store.updateSessionSetup(B, s.id, setup)).toBeUndefined();
    const updated = await store.updateSessionSetup(A, s.id, setup);
    expect(updated).toMatchObject({ scenarioId: 'kestrel-lane-outage-bridge', traineeId: 't-1' });
    // Undefined trainee keeps the link.
    expect(await store.updateSessionSetup(A, s.id, { ...setup, traineeId: undefined })).toMatchObject({ traineeId: 't-1' });
    // A stale copy saved later does not undo the setup.
    await store.save(A, { ...s, status: 'ACTIVE', updatedAt: NOW });
    expect(await store.findById(A, s.id)).toMatchObject({ scenarioId: 'kestrel-lane-outage-bridge', scenarioVersion: '1.0.0', traineeId: 't-1', status: 'ACTIVE' });
    // Once the simulation started, setup is refused.
    expect(await store.updateSessionSetup(A, s.id, { ...setup, scenarioId: DEMO_SCENARIO.id })).toBeUndefined();
    expect((await store.findById(A, s.id))?.scenarioId).toBe('kestrel-lane-outage-bridge');
  });

  it('stores one PIN per trainee with a code unique per tenant', async () => {
    const store = await make();
    await store.setTraineePin(A, pin('t-1', '1234'));
    await expect(store.setTraineePin(A, pin('t-2', '1234'))).rejects.toBeInstanceOf(DuplicatePinCodeError);
    // Another tenant may use the same code; lookups never cross tenants.
    await store.setTraineePin(B, pin('t-9', '1234'));
    expect((await store.findPinByCode(A, '1234'))?.traineeId).toBe('t-1');
    expect((await store.findPinByCode(B, '1234'))?.traineeId).toBe('t-9');
    // Replacing a trainee's PIN frees the old code.
    await store.setTraineePin(A, pin('t-1', '5678'));
    expect(await store.findPinByCode(A, '1234')).toBeUndefined();
    expect(await store.deleteTraineePin(B, 't-1')).toBe(false);
    expect(await store.deleteTraineePin(A, 't-1')).toBe(true);
    expect(await store.findPinByCode(A, '5678')).toBeUndefined();
  });

  it('deleting a trainee deletes their PIN', async () => {
    const store = await make();
    const t = await store.getOrCreateTrainee(A, { callerKey: 'k', newId: 't-1', now: NOW });
    await store.setTraineePin(A, pin(t.id, '1111'));
    await store.deleteTrainee(A, t.id);
    expect(await store.findPinByCode(A, '1111')).toBeUndefined();
  });

  it('creates an assignment once per cohort, scenario version and due time, per tenant', async () => {
    const store = await make();
    expect((await store.createAssignment(A, assignment('a-1'))).created).toBe(true);
    const again = await store.createAssignment(A, assignment('a-2'));
    expect(again).toEqual({ assignment: assignment('a-1'), created: false });
    expect((await store.createAssignment(A, assignment('a-3', { dueAt: '2027-01-11T00:00:00.000Z' }))).created).toBe(true);
    expect((await store.createAssignment(B, assignment('a-1'))).created).toBe(true);
    expect((await store.listAssignments(A)).map((x) => x.id)).toEqual(['a-1', 'a-3']);
    expect((await store.listAssignments(B)).map((x) => x.id)).toEqual(['a-1']);
  });
});
