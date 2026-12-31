import { describe, expect, it } from 'vitest';
import { FIRST_REPLY_MEMORY_RULE } from '../../src/characters/prompt.js';
import { buildPastCallsNote, readScore, type PastCall } from '../../src/memory/past-calls.js';
import { PAST_CALL_MEMORY_NOTICE, TRAINING_NOTICE, trainingNotice } from '../../src/safety/notices.js';
import { PastCallsService } from '../../src/simulation/past-calls-service.js';
import type { ScoreRecord, SessionRecord } from '../../src/store/types.js';
import { makeStack, testCallSid } from '../helpers.js';

/** Task M1, decision 0017: characters may know how a trainee's earlier calls went. */

const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };

function scoreJson(kind: 'success' | 'partial' | 'failure' | undefined, dims: [string, boolean][]): string {
  return JSON.stringify({
    rubricId: 'r',
    rubricVersion: '1.0.0',
    scenario: { id: 's', version: '1.0.0' },
    status: 'scored',
    outcome: kind === undefined ? null : { id: 'o', kind },
    overall: { points: 1, maxPoints: 2, percent: 50 },
    dimensions: dims.map(([title, achieved]) => ({
      id: title.toLowerCase().replace(/\s+/g, '-'),
      title,
      learningObjective: 'x',
      weight: 1,
      max: 1,
      status: 'scored',
      score: achieved ? 1 : 0,
      counted: true,
      evidenceTurnIds: [],
      explanation: 'x',
      achieved,
    })),
    suggestions: [],
  });
}

const call = (over: Partial<PastCall> = {}): PastCall => ({ endReason: 'scenario_completed', outcome: undefined, achieved: [], missed: [], ...over });

describe('past-call note', () => {
  it('describes the most recent call in detail and older ones briefly, newest first', () => {
    const note = buildPastCallsNote(
      [
        call({ outcome: 'failure', achieved: ['Acknowledging emotion'], missed: ['Verifying before terms', 'Securing more time'] }),
        call({ endReason: 'stop_phrase' }),
        call({ endReason: 'ws_closed' }),
      ],
      5,
    );
    expect(note).toBe(
      [
        'EARLIER PRACTICE CALLS FROM THIS CALLER (same scenario). These are facts about how the calls went, not things that were said. You may refer to them briefly and in character if it fits. They do not change what you know or may reveal now.',
        '- Earlier calls: 5.',
        '- Most recent: it ended badly for them. They did well at: Acknowledging emotion. They did not manage: Verifying before terms, Securing more time.',
        '- Before that: they stopped the exercise early.',
        '- Before that: the call ended before any result.',
      ].join('\n'),
    );
  });

  it('describes at most three calls, and nothing when there are none', () => {
    const note = buildPastCallsNote([call(), call(), call(), call()], 4) ?? '';
    expect(note.match(/- Before that/g)).toHaveLength(2);
    expect(buildPastCallsNote([], 0)).toBeUndefined();
  });

  it('reads outcome and rubric titles from a stored score, and ignores anything unexpected', () => {
    expect(readScore(scoreJson('success', [['Open questions', true], ['No promises', false]]))).toEqual({
      outcome: 'success',
      achieved: ['Open questions'],
      missed: ['No promises'],
    });
    const empty = { outcome: undefined, achieved: [], missed: [] };
    expect(readScore('not json')).toEqual(empty);
    expect(readScore(JSON.stringify({ status: 'not_scorable', outcome: null, dimensions: [] }))).toEqual(empty);
    expect(readScore(JSON.stringify({ status: 'scored', dimensions: 'x' }))).toEqual(empty);
  });

  it('adds one sentence to the training notice only when memory is on', () => {
    expect(trainingNotice(false)).toBe(TRAINING_NOTICE);
    expect(trainingNotice(true)).toContain(`replies. ${PAST_CALL_MEMORY_NOTICE} If you have a real emergency`);
  });
});

describe('PastCallsService', () => {
  function setup() {
    const s = makeStack();
    let n = 0;
    /** A finished call for `traineeId`, ended as given, optionally scored. */
    const finished = async (
      ctx: { tenantId: string },
      traineeId: string,
      end: { reason?: string; stop?: 'STOPPED_BY_TRAINEE' | 'SAFETY_STOPPED'; score?: string; scenarioId?: string } = {},
    ): Promise<SessionRecord> => {
      n += 1;
      s.clock.advance(60_000);
      const session = await s.sessions.registerCall(ctx, testCallSid(n), { traineeId });
      if (end.scenarioId !== undefined) {
        await s.sessions.applySetup(ctx, session.id, { scenarioId: end.scenarioId, scenarioVersion: '1.0.0', traineeId, reason: 'menu' });
      }
      if (end.stop !== undefined) {
        // Only an active call can be stopped.
        await s.sessions.attachConnection(ctx, { callSid: testCallSid(n), relaySessionId: `VX${String(n)}`, reconnect: false });
        await s.sessions.stop(ctx, session.id, end.stop, end.reason ?? 'stop_phrase');
      }
      else await s.sessions.end(ctx, session.id, end.reason ?? 'scenario_completed');
      if (end.score !== undefined) {
        const record: ScoreRecord = {
          id: `score-${String(n)}`,
          sessionId: session.id,
          traineeId,
          rubricId: 'r',
          rubricVersion: '1.0.0',
          status: 'scored',
          overallPercent: 50,
          result: end.score,
          resultHash: 'h',
          reason: 'session_end',
          supersedes: undefined,
          correlationId: session.correlationId,
          calculatedAt: s.clock.now().toISOString(),
        };
        await s.repo.appendScore(ctx, record);
      }
      return session;
    };
    const current = async (ctx: { tenantId: string }, traineeId: string | undefined) => {
      n += 1;
      s.clock.advance(60_000);
      return s.sessions.registerCall(ctx, testCallSid(n), traineeId === undefined ? {} : { traineeId });
    };
    return { s, finished, current, svc: new PastCallsService(s.repo) };
  }

  it("uses only this tenant's finished calls of the same trainee and scenario, newest first", async () => {
    const { finished, current, svc } = setup();
    await finished(A, 't1', { reason: 'silence_timeout' });
    await finished(A, 't1', { score: scoreJson('partial', [['Open questions', true]]) });
    await finished(A, 't2'); // another trainee
    await finished(B, 't1'); // same trainee id in another tenant
    await finished(A, 't1', { scenarioId: 'cobalt-ridge-billing-dispute' }); // another scenario
    const now = await current(A, 't1');
    const r = await svc.load(A, now);
    expect(r.earlierCalls).toBe(2);
    expect(r.note).toContain('- Earlier calls: 2.');
    expect(r.note).toContain('- Most recent: it ended with a partial result. They did well at: Open questions.');
    expect(r.note).toContain('- Before that: they went quiet and the call ended.');
  });

  it('leaves out calls that ended on an emergency phrase', async () => {
    const { finished, current, svc } = setup();
    await finished(A, 't1', { stop: 'SAFETY_STOPPED', reason: 'emergency_indicator' });
    expect(await svc.load(A, await current(A, 't1'))).toEqual({ note: undefined, earlierCalls: 0 });
  });

  it('uses the latest score of a re-scored call', async () => {
    const { s, finished, current, svc } = setup();
    const old = await finished(A, 't1', { score: scoreJson('failure', []) });
    await s.repo.appendScore(A, {
      id: 'score-rescore',
      sessionId: old.id,
      traineeId: 't1',
      rubricId: 'r',
      rubricVersion: '1.0.1',
      status: 'scored',
      overallPercent: 90,
      result: scoreJson('success', []),
      resultHash: 'h2',
      reason: 'rescore',
      supersedes: 'score-1',
      correlationId: old.correlationId,
      calculatedAt: s.clock.now().toISOString(),
    });
    expect((await svc.load(A, await current(A, 't1'))).note).toContain('Most recent: it ended well for them.');
  });

  it('has nothing for a call without a trainee, or a first call', async () => {
    const { current, svc } = setup();
    expect(await svc.load(A, await current(A, undefined))).toEqual({ note: undefined, earlierCalls: 0 });
    expect(await svc.load(A, await current(A, 't9'))).toEqual({ note: undefined, earlierCalls: 0 });
  });

  it('the dialogue service loads the note once per session and adds it to the prompt', async () => {
    let loads = 0;
    const s = makeStack({
      pastCalls: {
        load: () => {
          loads += 1;
          return Promise.resolve({ note: 'EARLIER PRACTICE CALLS FROM THIS CALLER (test note)', earlierCalls: 2 });
        },
      },
    });
    const session = await s.sessions.registerCall(A, testCallSid(1), { traineeId: 't1' });
    await s.dialogue.handleTurn(A, session, 'Hello.');
    await s.dialogue.handleTurn(A, session, 'Are you there?');
    expect(loads).toBe(1);
    expect(s.model.inputs.every((i) => i.system.includes('EARLIER PRACTICE CALLS FROM THIS CALLER (test note)'))).toBe(true);
    // Only the first reply is asked to show that the character remembers.
    expect(s.model.inputs[0]?.system.endsWith(FIRST_REPLY_MEMORY_RULE)).toBe(true);
    expect(s.model.inputs[1]?.system).not.toContain(FIRST_REPLY_MEMORY_RULE);
    // The log has the count only.
    expect(s.sink.text).toContain('"earlierCalls":2');
    expect(s.sink.text).not.toContain('test note');
  });

  it('a memory that cannot be loaded does not break the turn', async () => {
    const s = makeStack({ pastCalls: { load: () => Promise.reject(new Error('store down')) } });
    const session = await s.sessions.registerCall(A, testCallSid(1), { traineeId: 't1' });
    s.model.reply({ speech: 'Talk.' });
    expect(await s.dialogue.handleTurn(A, session, 'Hello.')).toEqual({ speech: 'Talk.', kind: 'npc' });
    expect(s.model.inputs[0]?.system).not.toContain('EARLIER PRACTICE CALLS');
    expect(s.sink.text).toContain('past-call memory could not be loaded');
  });

  it('a call still in progress is not an earlier call', async () => {
    const { current, svc } = setup();
    await current(A, 't1'); // never ended
    expect((await svc.load(A, await current(A, 't1'))).earlierCalls).toBe(0);
  });
});
