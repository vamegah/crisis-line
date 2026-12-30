import { afterEach, describe, expect, it } from 'vitest';
import { closePgStores, openPgStore } from '../pg.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import type { Store, TenantRecord } from '../../src/store/types.js';
import { DEMO_SCENARIO, testCallSid } from '../helpers.js';

/** G10 store contract for tenants and numbers, identical for both stores. */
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
const tenant = (id: string, settings: TenantRecord['settings'] = {}): TenantRecord => ({ id, name: `Tenant ${id}`, settings, createdAt: NOW, updatedAt: NOW });

describe.each(factories)('G10 store contract: %s', (_name, make) => {
  it('creates, reads, lists and updates tenants; rejects duplicates and invalid settings', async () => {
    const store = await make();
    await store.createTenant(tenant('b-org', { transcriptRetentionDays: 7, scenarioMenu: ['kestrel-lane-outage-bridge@1.0.0'] }));
    await store.createTenant(tenant('a-org'));
    await expect(store.createTenant(tenant('a-org'))).rejects.toThrow(/duplicate tenant/);
    await expect(store.createTenant(tenant('c-org', { transcriptRetentionDays: 0 }))).rejects.toThrow();
    expect((await store.listTenants()).map((t) => t.id)).toEqual(['a-org', 'b-org']);
    expect((await store.getTenant('b-org'))?.settings).toEqual({ transcriptRetentionDays: 7, scenarioMenu: ['kestrel-lane-outage-bridge@1.0.0'] });
    expect(await store.updateTenantSettings('b-org', { maxConcurrentCalls: 2 }, '2026-12-31T00:00:00.000Z')).toBe(true);
    expect(await store.getTenant('b-org')).toMatchObject({ settings: { maxConcurrentCalls: 2 }, updatedAt: '2026-12-31T00:00:00.000Z' });
    expect(await store.updateTenantSettings('nope', {}, NOW)).toBe(false);
    await expect(store.updateTenantSettings('b-org', { maxConcurrentCalls: -1 }, NOW)).rejects.toThrow();
    expect(await store.getTenant('nope')).toBeUndefined();
  });

  it('maps numbers to one tenant at a time and lists them per tenant', async () => {
    const store = await make();
    await store.mapNumber({ number: '+12065550111', tenantId: 'a-org', createdAt: NOW });
    await store.mapNumber({ number: '+12065550112', tenantId: 'a-org', createdAt: NOW });
    expect(await store.findTenantForNumber('+12065550111')).toBe('a-org');
    // Re-mapping moves the number.
    await store.mapNumber({ number: '+12065550111', tenantId: 'b-org', createdAt: NOW });
    expect(await store.findTenantForNumber('+12065550111')).toBe('b-org');
    expect((await store.listNumbers({ tenantId: 'a-org' })).map((n) => n.number)).toEqual(['+12065550112']);
    expect((await store.listNumbers({ tenantId: 'b-org' })).map((n) => n.number)).toEqual(['+12065550111']);
    expect(await store.unmapNumber('+12065550111')).toBe(true);
    expect(await store.unmapNumber('+12065550111')).toBe(false);
    expect(await store.findTenantForNumber('+12065550111')).toBeUndefined();
  });

  it('finds the tenant of a call from its session', async () => {
    const store = await make();
    await store.getOrCreateByCallSid({ tenantId: 'b-org' }, {
      callSid: testCallSid(7),
      newId: 's-7',
      correlationId: 'c-7',
      scenarioId: DEMO_SCENARIO.id,
      scenarioVersion: DEMO_SCENARIO.version,
      now: NOW,
    });
    expect(await store.findTenantForCall(testCallSid(7))).toBe('b-org');
    expect(await store.findTenantForCall(testCallSid(8))).toBeUndefined();
  });
});
