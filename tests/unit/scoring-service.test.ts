import { afterEach, describe, expect, it } from 'vitest';
import { closePgStores, openPgStore } from '../pg.js';

afterEach(closePgStores);
import { RetentionService } from '../../src/privacy/retention.js';
import type { ScoreResult } from '../../src/scoring/scorer.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import type { ScoreRecord, Store } from '../../src/store/types.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { makeStack, testCallSid } from '../helpers.js';

const T = { tenantId: 'tenant-a' };
const DAY = 24 * 60 * 60 * 1000;

async function call(opts: { consent: 'granted' | 'declined'; traineeId?: string; n?: number; stack?: ReturnType<typeof makeStack> }) {
  const s = opts.stack ?? makeStack();
  const n = opts.n ?? 1;
  const session = await s.sessions.registerCall(T, testCallSid(n), opts.traineeId === undefined ? {} : { traineeId: opts.traineeId });
  await s.sessions.attachConnection(T, { callSid: testCallSid(n), relaySessionId: `VX${String(n)}`, reconnect: false });
  await s.consent.respond(T, session.id, { method: 'dtmf', answer: opts.consent });
  const turn = (text: string) => s.dialogue.handleTurn(T, session, text);
  s.model.reply({ speech: 'Talk.' });
  await turn('Hello, this is the incident lead.');
  s.model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'it sounds like you are under pressure' }] });
  await turn('It sounds like you are under pressure.');
  s.model.reply({ speech: 'Maybe.' });
  await turn('What would it take to get more time?');
  await s.sessions.end(T, session.id, 'done');
  return { ...s, session };
}

const parse = (r: ScoreRecord | undefined) => JSON.parse(r?.result ?? '{}') as ScoreResult;

describe('ScoringService (P6.4, P6.6, AC8.6, AC8.9)', () => {
  it('scores a consented session with rubric version, outcome, evidence and timestamp', async () => {
    const s = await call({ consent: 'granted', traineeId: 'trainee-1' });
    const rec = await s.scoring.scoreSession(T, s.session.id, { reason: 'session_end' });
    expect(rec).toMatchObject({
      sessionId: s.session.id,
      traineeId: 'trainee-1',
      rubricId: 'negotiation-core',
      rubricVersion: '1.0.0',
      status: 'scored',
      reason: 'session_end',
      supersedes: undefined,
      correlationId: s.session.correlationId,
      calculatedAt: s.clock.now().toISOString(),
    });
    const result = parse(rec);
    expect(result.outcome).toBeNull();
    const byId = Object.fromEntries(result.dimensions.map((d) => [d.id, d]));
    expect(byId['tactical-empathy']?.evidenceTurnIds).toEqual(['T3']);
    expect(byId['open-questions']?.evidenceTurnIds).toEqual(['T5']);
    expect(rec?.overallPercent).toBe(result.overall?.percent);
    // Every referenced turn exists in the stored transcript (AC8.3).
    const turnIds = new Set((await s.repo.listTranscript(T, s.session.id)).map((t) => t.turnId));
    for (const d of result.dimensions) for (const id of d.evidenceTurnIds) expect(turnIds).toContain(id);
    // The stored result holds turn ids, not transcript text.
    expect(rec?.result).not.toContain('under pressure');
  });

  it('records a declined session as not scorable', async () => {
    const s = await call({ consent: 'declined' });
    const rec = await s.scoring.scoreSession(T, s.session.id, { reason: 'session_end' });
    expect(rec).toMatchObject({ status: 'not_scorable', overallPercent: undefined });
    expect(parse(rec).reason).toBe('no_transcript');
  });

  it('scores a session only once at session end', async () => {
    const s = await call({ consent: 'granted' });
    const a = await s.scoring.scoreSession(T, s.session.id, { reason: 'session_end' });
    const b = await s.scoring.scoreSession(T, s.session.id, { reason: 'session_end' });
    expect(b?.id).toBe(a?.id);
    expect(await s.repo.listScores(T, s.session.id)).toHaveLength(1);
  });

  it('a re-score appends a new record, keeps the old one, and writes an audit entry', async () => {
    const s = await call({ consent: 'granted', traineeId: 'trainee-1' });
    const first = await s.scoring.scoreSession(T, s.session.id, { reason: 'session_end' });
    s.clock.advance(1000);
    const second = await s.scoring.scoreSession(T, s.session.id, { reason: 'rescore', actor: 'trainer:t1' });
    const history = await s.repo.listScores(T, s.session.id);
    expect(history.map((h) => h.id)).toEqual([first?.id, second?.id]);
    expect(second).toMatchObject({ reason: 'rescore', supersedes: first?.id });
    expect(second?.resultHash).toBe(first?.resultHash);
    expect(second?.calculatedAt).not.toBe(first?.calculatedAt);
    expect((await s.repo.listScoresByTrainee(T, 'trainee-1')).map((h) => h.id)).toEqual([first?.id, second?.id]);
    const audit = (await s.repo.listAudit(T)).at(-1);
    expect(audit).toMatchObject({ actor: 'trainer:t1', action: 'score.rescored', target: `session:${s.session.id}` });
    expect(JSON.parse(audit?.details ?? '{}')).toMatchObject({ scoreId: second?.id, supersedes: first?.id, rubricVersion: '1.0.0' });
  });

  it('refuses a rubric that does not apply and unknown sessions', async () => {
    const s = await call({ consent: 'granted' });
    expect(await s.scoring.scoreSession(T, s.session.id, { reason: 'rescore', actor: 'x', rubric: { id: 'nope', version: '9.9.9' } })).toBeUndefined();
    expect(await s.scoring.scoreSession(T, 'missing', { reason: 'session_end' })).toBeUndefined();
    expect(await s.scoring.scoreSession({ tenantId: 'tenant-b' }, s.session.id, { reason: 'session_end' })).toBeUndefined();
  });

  it('builds feedback with supporting moments from the transcript', async () => {
    const s = await call({ consent: 'granted' });
    const rec = await s.scoring.scoreSession(T, s.session.id, { reason: 'session_end' });
    const fb = await s.scoring.feedback(T, rec?.id ?? '');
    expect(fb?.moments).toContainEqual({
      turnId: 'T3',
      dimension: 'tactical-empathy',
      text: 'It sounds like you are under pressure.',
      at: s.clock.now().toISOString(),
      offsetSeconds: 0, // the fake clock does not move during the call
    });
    expect(await s.scoring.feedback({ tenantId: 'tenant-b' }, rec?.id ?? '')).toBeUndefined();
  });
});

describe('score retention and deletion (P6.6, AC7.4, AC7.5)', () => {
  it('purges scores after 365 days and transcripts after 30, so old moments show as unavailable', async () => {
    const s = await call({ consent: 'granted' });
    const rec = await s.scoring.scoreSession(T, s.session.id, { reason: 'session_end' });
    const svc = new RetentionService({ repo: s.repo, clock: s.clock, logger: s.logger, policyFor: () => ({ transcriptDays: 30, auditDays: 90, scoreDays: 365 }) });
    s.clock.advance(31 * DAY);
    expect((await svc.purge(T))?.scores).toBe(0);
    const fb = await s.scoring.feedback(T, rec?.id ?? '');
    expect(fb?.strengths.length).toBeGreaterThan(0);
    expect(fb?.moments.every((m) => m.text === undefined)).toBe(true);
    s.clock.advance(335 * DAY);
    expect((await svc.purge(T))?.scores).toBe(1);
    expect(await s.repo.listScores(T, s.session.id)).toEqual([]);
  });

  it.each([
    ['in-memory', (): Store | Promise<Store> => new InMemorySessionRepository()],
    ['sqlite', (): Store | Promise<Store> => new SqliteStore(':memory:')],
    // G12: the PostgreSQL store on pg-mem, or on real PostgreSQL with DATABASE_URL_TEST.
    ['postgres', async (): Promise<Store> => (await openPgStore()).store],
  ] as const)('deleting a trainee deletes their scores only (%s)', async (_name, make) => {
    const repo = await make();
    const stack = makeStack({ repo });
    const a = await call({ consent: 'granted', traineeId: 'trainee-1', n: 1, stack });
    const b = await call({ consent: 'granted', traineeId: 'trainee-2', n: 2, stack });
    await repo.getOrCreateTrainee(T, { callerKey: 'k1', newId: 'trainee-1', now: a.clock.now().toISOString() });
    await a.scoring.scoreSession(T, a.session.id, { reason: 'session_end' });
    await b.scoring.scoreSession(T, b.session.id, { reason: 'session_end' });
    const svc = new RetentionService({ repo, clock: a.clock, logger: a.logger, policyFor: () => undefined });
    const r = await svc.deleteTrainee(T, 'trainee-1', 'admin:test');
    expect(r).toMatchObject({ deleted: true, counts: { sessions: 1, scores: 1 } });
    expect(await repo.listScoresByTrainee(T, 'trainee-1')).toEqual([]);
    expect(await repo.listScoresByTrainee(T, 'trainee-2')).toHaveLength(1);
    expect(await repo.listScoresByTrainee({ tenantId: 'tenant-b' }, 'trainee-2')).toEqual([]);
    if (repo instanceof SqliteStore) repo.close();
  });
});
