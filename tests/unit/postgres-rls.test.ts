import { afterEach, describe, expect, it } from 'vitest';
import { DEMO_SCENARIO, testCallSid } from '../helpers.js';
import { closePgStores, openPgStore, REAL_PG } from '../pg.js';

/**
 * G12 row-level security (decision 0013). pg-mem has no row-level security, so these tests run
 * only against the real PostgreSQL started by `npm run test:pg` (DATABASE_URL_TEST).
 */
afterEach(closePgStores);

const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };
const NOW = '2026-12-30T12:00:00.000Z';
const session = (n: number) => ({
  callSid: testCallSid(n),
  newId: `s-${String(n)}`,
  correlationId: `c-${String(n)}`,
  scenarioId: DEMO_SCENARIO.id,
  scenarioVersion: DEMO_SCENARIO.version,
  now: NOW,
});

describe.runIf(REAL_PG)('row-level security on PostgreSQL (G12)', () => {
  async function seeded() {
    const o = await openPgStore();
    await o.store.getOrCreateByCallSid(A, session(1));
    await o.store.getOrCreateByCallSid(B, session(2));
    return o;
  }
  async function count(o: Awaited<ReturnType<typeof seeded>>, setup: string[], sql = 'SELECT count(*)::int AS n FROM sessions') {
    const c = await o.pool.connect();
    try {
      await c.query('BEGIN');
      for (const s of setup) await c.query(s);
      return (await c.query<{ n: number }>(sql)).rows[0]?.n;
    } finally {
      // Always end the transaction, also after an expected error, before the client goes back to the pool.
      await c.query('ROLLBACK');
      c.release();
    }
  }

  it('the application role is subject to row-level security', async () => {
    const { store } = await openPgStore();
    expect(await store.rlsEnforced()).toBe(true);
  });

  it('a query without a tenant setting sees no rows', async () => {
    expect(await count(await seeded(), [])).toBe(0);
  });

  it('a tenant sees only its own rows, even when the query names another tenant', async () => {
    const o = await seeded();
    const asA = ["SELECT set_config('app.tenant_id', 'tenant-a', true)"];
    expect(await count(o, asA)).toBe(1);
    expect(await count(o, asA, "SELECT count(*)::int AS n FROM sessions WHERE tenant_id = 'tenant-b'")).toBe(0);
  });

  it('a tenant cannot write a row for another tenant, and system scope cannot write at all', async () => {
    const o = await seeded();
    const insert = (tenant: string) =>
      `INSERT INTO cohorts (tenant_id, id, name, created_at) VALUES ('${tenant}', 'c-x', 'X', now())`;
    await expect(count(o, ["SELECT set_config('app.tenant_id', 'tenant-a', true)", insert('tenant-b')])).rejects.toThrow(/row-level security/);
    await expect(count(o, ["SELECT set_config('app.scope', 'system', true)", insert('tenant-a')])).rejects.toThrow(/row-level security/);
  });

  it('system scope reads across tenants only for the lookups that establish a tenant', async () => {
    const o = await seeded();
    expect(await count(o, ["SELECT set_config('app.scope', 'system', true)"])).toBe(2);
    expect(await o.store.findTenantForCall(testCallSid(2))).toBe('tenant-b');
    // Normal store reads keep using the tenant, so A cannot see B's session.
    expect(await o.store.findByCallSid(A, testCallSid(2))).toBeUndefined();
  });
});
