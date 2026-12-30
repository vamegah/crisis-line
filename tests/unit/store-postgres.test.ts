import { afterEach, describe, expect, it } from 'vitest';
import { closePgStores, openPgStore, REAL_PG } from '../pg.js';

/** G12: behavior specific to the PostgreSQL store (decision 0013). */
afterEach(closePgStores);

const A = { tenantId: 'tenant-a' };
const NOW = '2026-12-30T12:00:00.000Z';

describe(`PostgresStore on ${REAL_PG ? 'PostgreSQL' : 'pg-mem'} (G12)`, () => {
  it('applies migrations once and reports the schema version', async () => {
    const { store } = await openPgStore();
    expect(await store.schemaVersions()).toEqual(REAL_PG ? [1, 2] : [1]);
    await store.ping();
  });

  it('gives concurrent audit writers distinct, gap-free sequence numbers', async () => {
    const { store } = await openPgStore();
    const entries = await Promise.all(
      Array.from({ length: 8 }, (_, i) => store.appendAudit(A, { actor: 'test', action: `a${String(i)}`, target: 't', details: '{}', correlationId: undefined, at: NOW })),
    );
    expect(entries.map((e) => e.seq).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('gives concurrent lifecycle events of one session distinct sequence numbers', async () => {
    const { store } = await openPgStore();
    const events = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        store.appendEvent(A, { sessionId: 's-1', type: 'x', from: undefined, to: undefined, reason: `r${String(i)}`, correlationId: 'c', at: NOW }),
      ),
    );
    expect(events.map((e) => e.seq).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('round-trips timestamps as the same ISO strings', async () => {
    const { store } = await openPgStore();
    await store.createCohort(A, { id: 'c-1', name: 'C', createdAt: '2026-12-30T12:34:56.789Z' });
    expect((await store.listCohorts(A))[0]?.createdAt).toBe('2026-12-30T12:34:56.789Z');
  });
});
