import { afterEach, describe, expect, it } from 'vitest';
import { closePgStores, openPgStore } from '../pg.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import type { Store } from '../../src/store/types.js';
import { DEMO_SCENARIO, testCallSid } from '../helpers.js';

const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };
const NOW = '2026-12-29T12:00:00.000Z';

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

function newSession(n: number, traineeId?: string) {
  return {
    callSid: testCallSid(n),
    newId: `s-${String(n)}`,
    correlationId: `corr-${String(n)}`,
    scenarioId: DEMO_SCENARIO.id,
    scenarioVersion: DEMO_SCENARIO.version,
    now: NOW,
    ...(traineeId === undefined ? {} : { traineeId }),
  };
}

describe.each(factories)('privacy store contract and isolation: %s (P5.8, AC7.3)', (_name, make) => {
  /** 2 tenants x 2 trainees x 2 sessions, each with a consent, a transcript turn and a summary. */
  async function seed(store: Store): Promise<Record<string, string[]>> {
    const ids: Record<string, string[]> = {};
    let n = 0;
    for (const ctx of [A, B]) {
      for (const t of ['t1', 't2']) {
        const trainee = await store.getOrCreateTrainee(ctx, { callerKey: `${ctx.tenantId}-${t}`, newId: `${ctx.tenantId}-${t}`, now: NOW });
        const list: string[] = [];
        for (let i = 0; i < 2; i++) {
          n += 1;
          const { session } = await store.getOrCreateByCallSid(ctx, newSession(n, trainee.id));
          await store.recordConsent(ctx, { sessionId: session.id, kind: 'transcript', method: 'dtmf', outcome: 'granted', at: NOW });
          await store.appendTranscript(ctx, {
            sessionId: session.id,
            turnId: 'T1',
            speaker: 'trainee',
            characterId: undefined,
            text: `words ${session.id}`,
            at: NOW,
          });
          await store.saveSummary(ctx, { sessionId: session.id, summary: `summary ${session.id}`, at: NOW });
          list.push(session.id);
        }
        ids[`${ctx.tenantId}/${t}`] = list;
      }
      await store.appendAudit(ctx, { actor: 'system', action: 'seeded', target: `tenant:${ctx.tenantId}`, details: '{}', correlationId: undefined, at: NOW });
    }
    return ids;
  }
  const first = (ids: Record<string, string[]>, key: string) => ids[key]?.[0] ?? 'missing';

  it('getOrCreateTrainee is idempotent per tenant and caller key', async () => {
    const store = await make();
    const a = await store.getOrCreateTrainee(A, { callerKey: 'k', newId: 'one', now: NOW });
    const again = await store.getOrCreateTrainee(A, { callerKey: 'k', newId: 'two', now: NOW });
    const b = await store.getOrCreateTrainee(B, { callerKey: 'k', newId: 'three', now: NOW });
    expect([a.id, again.id, b.id]).toEqual(['one', 'one', 'three']);
  });

  it('keeps the trainee link and saves consent status', async () => {
    const store = await make();
    const { session } = await store.getOrCreateByCallSid(A, newSession(1, 'tr'));
    expect(session).toMatchObject({ traineeId: 'tr', consentStatus: 'pending' });
    session.consentStatus = 'granted';
    await store.save(A, session);
    expect(await store.findById(A, session.id)).toMatchObject({ traineeId: 'tr', consentStatus: 'granted' });
  });

  it('keeps transcript turns in write order', async () => {
    const store = await make();
    for (const id of ['T1', 'N2', 'T3']) {
      await store.appendTranscript(A, { sessionId: 's', turnId: id, speaker: 'trainee', characterId: undefined, text: id, at: NOW });
    }
    expect((await store.listTranscript(A, 's')).map((t) => t.turnId)).toEqual(['T1', 'N2', 'T3']);
  });

  it('a wrong tenant, trainee or session sees nothing', async () => {
    const store = await make();
    const ids = await seed(store);
    const aSession = first(ids, 'tenant-a/t1');
    expect(await store.listTranscript(A, aSession)).toEqual([expect.objectContaining({ text: `words ${aSession}` })]);
    expect(await store.listTranscript(B, aSession)).toEqual([]);
    expect(await store.listConsents(B, aSession)).toEqual([]);
    expect(await store.getSummary(B, aSession)).toBeUndefined();
    expect(await store.findTrainee(B, 'tenant-a-t1')).toBeUndefined();
    expect(await store.listSessionsByTrainee(B, 'tenant-a-t1')).toEqual([]);
    expect((await store.listSessionsByTrainee(A, 'tenant-a-t1')).map((s) => s.id)).toEqual(ids['tenant-a/t1']);
    expect((await store.listSessionsByTrainee(A, 'tenant-a-t2')).map((s) => s.id)).toEqual(ids['tenant-a/t2']);
    expect((await store.listAudit(A)).map((e) => e.target)).toEqual(['tenant:tenant-a']);
    // One session's transcript never includes another session's turns.
    expect(await store.listTranscript(A, ids['tenant-a/t1']?.[1] ?? '')).toEqual([
      expect.objectContaining({ text: `words ${ids['tenant-a/t1']?.[1] ?? ''}` }),
    ]);
  });

  it('deleting a trainee affects only that trainee in that tenant', async () => {
    const store = await make();
    const ids = await seed(store);
    expect(await store.deleteTrainee(A, 'tenant-a-t1')).toEqual({ sessions: 2, transcriptTurns: 2, consents: 2, scores: 0 });
    for (const id of ids['tenant-a/t1'] ?? []) {
      expect(await store.findById(A, id)).toBeUndefined();
      expect(await store.listTranscript(A, id)).toEqual([]);
      expect(await store.listConsents(A, id)).toEqual([]);
      expect(await store.getSummary(A, id)).toBeUndefined();
    }
    for (const [key, ctx] of [['tenant-a/t2', A], ['tenant-b/t1', B], ['tenant-b/t2', B]] as const) {
      for (const id of ids[key] ?? []) expect(await store.listTranscript(ctx, id)).toHaveLength(1);
    }
    // The wrong tenant removes nothing.
    expect(await store.deleteTrainee(B, 'tenant-a-t2')).toEqual({ sessions: 0, transcriptTurns: 0, consents: 0, scores: 0 });
    expect(await store.findTrainee(A, 'tenant-a-t2')).toBeDefined();
  });

  it('purges only expired rows of the given tenant', async () => {
    const store = await make();
    const ids = await seed(store);
    const later = '2027-02-01T00:00:00.000Z';
    expect(await store.purgeExpired(A, { transcriptsBefore: later, auditBefore: later, scoresBefore: later })).toEqual({
      transcriptTurns: 4,
      summaries: 4,
      auditEntries: 1,
      scores: 0,
    });
    expect(await store.listTranscript(B, first(ids, 'tenant-b/t1'))).toHaveLength(1);
    expect(await store.listAudit(B)).toHaveLength(1);
    expect(await store.purgeExpired(B, { transcriptsBefore: NOW, auditBefore: NOW, scoresBefore: NOW })).toEqual({
      transcriptTurns: 0,
      summaries: 0,
      auditEntries: 0,
      scores: 0,
    });
  });
});
