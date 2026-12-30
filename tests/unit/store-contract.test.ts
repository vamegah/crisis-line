import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closePgStores, openPgStore } from '../pg.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import { SequenceConflictError, type Store, type StoredScenarioEvent } from '../../src/store/types.js';
import { DEMO_SCENARIO, testCallSid } from '../helpers.js';

const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };
const NOW = '2026-12-29T12:00:00.000Z';

function newSession(n: number, id = `s-${String(n)}`) {
  return {
    callSid: testCallSid(n),
    newId: id,
    correlationId: `corr-${String(n)}`,
    scenarioId: DEMO_SCENARIO.id,
    scenarioVersion: DEMO_SCENARIO.version,
    now: NOW,
  };
}

function scenarioEvent(sessionId: string, seq: number): StoredScenarioEvent {
  return {
    sessionId,
    seq,
    type: 'npc_turn',
    payload: '{"type":"npc_turn"}',
    records: '[]',
    stateHash: 'h',
    correlationId: 'corr',
    at: NOW,
  };
}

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

describe.each(factories)('store contract: %s (P2.7, AC7.1, AC7.3)', (_name, make) => {
  it('creates a session once per (tenant, callSid) and records the scenario version', async () => {
    const store = await make();
    const first = await store.getOrCreateByCallSid(A, newSession(1));
    const again = await store.getOrCreateByCallSid(A, newSession(1, 'other-id'));
    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.session.id).toBe('s-1');
    expect([again.session.scenarioId, again.session.scenarioVersion]).toEqual([DEMO_SCENARIO.id, DEMO_SCENARIO.version]);
  });

  it('saves and reads back session changes', async () => {
    const store = await make();
    const { session } = await store.getOrCreateByCallSid(A, newSession(1));
    session.status = 'ENDED';
    session.endReason = 'done';
    session.endedAt = NOW;
    session.connectionCount = 2;
    await store.save(A, session);
    expect(await store.findById(A, 's-1')).toMatchObject({ status: 'ENDED', endReason: 'done', connectionCount: 2 });
    expect(await store.findByCallSid(A, testCallSid(1))).toMatchObject({ id: 's-1' });
  });

  it('never returns another tenant\'s data', async () => {
    const store = await make();
    const { session } = await store.getOrCreateByCallSid(A, newSession(1));
    await store.appendEvent(A, { sessionId: 's-1', type: 't', from: undefined, to: 'CREATED', reason: 'r', correlationId: 'c', at: NOW });
    await store.appendScenarioEvent(A, scenarioEvent('s-1', 1));

    expect(await store.findById(B, 's-1')).toBeUndefined();
    expect(await store.findByCallSid(B, testCallSid(1))).toBeUndefined();
    expect(await store.listEvents(B, 's-1')).toEqual([]);
    expect(await store.listScenarioEvents(B, 's-1')).toEqual([]);
    await expect(store.save(B, session)).rejects.toThrow('tenant mismatch');

    // The same callSid in another tenant is a different session.
    const other = await store.getOrCreateByCallSid(B, newSession(1, 's-b'));
    expect(other.created).toBe(true);
  });

  it('numbers lifecycle events without gaps per session (AC3.8)', async () => {
    const store = await make();
    await store.getOrCreateByCallSid(A, newSession(1));
    for (let i = 0; i < 3; i++) {
      await store.appendEvent(A, { sessionId: 's-1', type: 't', from: undefined, to: undefined, reason: 'r', correlationId: 'c', at: NOW });
    }
    expect((await store.listEvents(A, 's-1')).map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('stores scenario events in order and rejects a duplicate seq', async () => {
    const store = await make();
    await store.appendScenarioEvent(A, scenarioEvent('s-1', 2));
    await store.appendScenarioEvent(A, scenarioEvent('s-1', 1));
    expect((await store.listScenarioEvents(A, 's-1')).map((e) => e.seq)).toEqual([1, 2]);
    await expect(store.appendScenarioEvent(A, scenarioEvent('s-1', 2))).rejects.toThrow(SequenceConflictError);
  });

  it('answers the readiness probe', async () => {
    await expect((await make()).ping()).resolves.toBeUndefined();
  });
});

describe('SqliteStore file persistence (P2.7)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('keeps data across reopen and applies migrations once', async () => {
    dir = mkdtempSync(join(tmpdir(), 'crisisline-db-'));
    const path = join(dir, 'nested', 'test.sqlite');
    const first = new SqliteStore(path);
    await first.getOrCreateByCallSid(A, newSession(1));
    await first.appendScenarioEvent(A, scenarioEvent('s-1', 1));
    first.close();

    const second = new SqliteStore(path);
    expect(second.schemaVersions()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(await second.findById(A, 's-1')).toMatchObject({ callSid: testCallSid(1) });
    expect(await second.listScenarioEvents(A, 's-1')).toHaveLength(1);
    second.close();
  });
});
