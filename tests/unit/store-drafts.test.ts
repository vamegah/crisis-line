import { afterEach, describe, expect, it } from 'vitest';
import { closePgStores, openPgStore } from '../pg.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import type { DraftRecord, Store } from '../../src/store/types.js';

/** G11 draft store contract, identical for both stores. */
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
const draft = (id: string, updatedAt: string): DraftRecord => ({
  id,
  scenarioId: 'new-scenario',
  scenarioVersion: '1.0.0',
  content: '{"scenario":{},"personas":[]}',
  revision: 1,
  status: 'draft',
  createdBy: 'user:a',
  updatedBy: 'user:a',
  createdAt: updatedAt,
  updatedAt,
  exportedAt: undefined,
});
const patch = (content: string) => ({ scenarioId: 'new-scenario', scenarioVersion: '1.1.0', content, updatedBy: 'user:b', updatedAt: '2026-12-30T13:00:00.000Z' });

describe.each(factories)('G11 draft store contract: %s', (_name, make) => {
  it('creates, lists newest first, and isolates drafts per tenant', async () => {
    const store = await make();
    await store.createDraft(A, draft('d-1', '2026-12-30T10:00:00.000Z'));
    await store.createDraft(A, draft('d-2', '2026-12-30T11:00:00.000Z'));
    await expect(store.createDraft(A, draft('d-1', '2026-12-30T12:00:00.000Z'))).rejects.toThrow(/duplicate draft/);
    expect((await store.listDrafts(A)).map((d) => d.id)).toEqual(['d-2', 'd-1']);
    expect(await store.listDrafts(B)).toEqual([]);
    expect(await store.getDraft(B, 'd-1')).toBeUndefined();
    expect(await store.updateDraft(B, 'd-1', 1, patch('{}'))).toEqual({ ok: false, reason: 'not_found' });
    expect(await store.deleteDraft(B, 'd-1')).toBe(false);
  });

  it('saves only from the current revision, and counts revisions up', async () => {
    const store = await make();
    await store.createDraft(A, draft('d-1', '2026-12-30T10:00:00.000Z'));
    const first = await store.updateDraft(A, 'd-1', 1, patch('{"a":1}'));
    expect(first).toMatchObject({ ok: true, draft: { revision: 2, content: '{"a":1}', scenarioVersion: '1.1.0', updatedBy: 'user:b' } });
    // A second author still on revision 1 is refused; nothing changes.
    expect(await store.updateDraft(A, 'd-1', 1, patch('{"b":2}'))).toEqual({ ok: false, reason: 'conflict' });
    expect((await store.getDraft(A, 'd-1'))?.content).toBe('{"a":1}');
    expect(await store.updateDraft(A, 'missing', 1, patch('{}'))).toEqual({ ok: false, reason: 'not_found' });
  });

  it('marks a draft exported and deletes it', async () => {
    const store = await make();
    await store.createDraft(A, draft('d-1', '2026-12-30T10:00:00.000Z'));
    expect(await store.markDraftExported(A, 'd-1', '2026-12-30T14:00:00.000Z')).toBe(true);
    expect(await store.getDraft(A, 'd-1')).toMatchObject({ status: 'exported', exportedAt: '2026-12-30T14:00:00.000Z' });
    expect(await store.deleteDraft(A, 'd-1')).toBe(true);
    expect(await store.getDraft(A, 'd-1')).toBeUndefined();
  });
});
