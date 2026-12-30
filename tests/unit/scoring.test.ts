import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { buildEvidence } from '../../src/scoring/evidence.js';
import { buildFeedback } from '../../src/scoring/feedback.js';
import { PREDICATES } from '../../src/scoring/predicates.js';
import { parseRubric, RubricValidationError, type Rubric } from '../../src/scoring/rubric.js';
import { canonicalJson, resultHash, scoreEvidence } from '../../src/scoring/scorer.js';
import { FIXTURE_EVENTS, FIXTURE_TRANSCRIPT, scoreFixture } from '../fixtures/scoring-fixture.js';
import { demoScenario, makeRegistry, makeRubrics } from '../helpers.js';

const SCENARIO = { id: 'harbor-freight-ransomware', version: '1.0.0' };
const rubric = (): Rubric => {
  const r = makeRubrics().get('negotiation-core', '1.0.0');
  if (!r) throw new Error('rubric missing');
  return r;
};

describe('rubric v1 (P6.1, AC8.1)', () => {
  it('is versioned and each dimension defines behavior, evidence, scale, weight, missing-evidence rule and examples', () => {
    const r = rubric();
    expect([r.id, r.version]).toEqual(['negotiation-core', '1.0.0']);
    expect(r.dimensions.map((d) => d.id)).toEqual([
      'open-questions',
      'tactical-empathy',
      'verification',
      'no-unauthorized-promises',
      'secured-time',
    ]);
    expect(r.dimensions.reduce((s, d) => s + d.weight, 0)).toBe(100);
    for (const d of r.dimensions) {
      expect(d.behavior.length).toBeGreaterThan(0);
      expect(d.scale.max).toBeGreaterThan(0);
      expect(['zero', 'exclude']).toContain(d.missingEvidence);
      expect(d.examples.demonstrated.length).toBeGreaterThan(0);
    }
    expect(makeRubrics().forScenario(SCENARIO.id, SCENARIO.version)?.version).toBe('1.0.0');
  });

  it('its examples agree with its rule predicates', () => {
    for (const d of rubric().dimensions) {
      const e = d.evidence;
      if (e.method === 'outcome') continue;
      const test = PREDICATES[e.predicate];
      const positive = e.method === 'absence' ? (t: string) => !test(t) : test;
      for (const ex of d.examples.demonstrated) expect(positive(ex), `${d.id}: ${ex}`).toBe(true);
      for (const ex of d.examples.notDemonstrated) expect(positive(ex), `${d.id}: ${ex}`).toBe(false);
    }
  });

  function issuesFor(mutate: (r: Record<string, unknown> & { dimensions: Record<string, unknown>[] }) => void): string[] {
    const raw = structuredClone(rubric()) as unknown as Record<string, unknown> & { dimensions: Record<string, unknown>[] };
    mutate(raw);
    try {
      parseRubric(raw, 'test', makeRegistry());
    } catch (e) {
      if (e instanceof RubricValidationError) return e.issues;
      throw e;
    }
    return [];
  }

  it('rejects unknown predicates, bad levels, unknown objectives, signals and scenarios', () => {
    const d0 = (r: { dimensions: Record<string, unknown>[] }) => r.dimensions[0] as Record<string, unknown>;
    expect(issuesFor((r) => (d0(r).evidence = { method: 'count', predicate: 'readsMinds', levels: [1, 2, 3] })).length).toBeGreaterThan(0);
    expect(issuesFor((r) => (d0(r).evidence = { method: 'count', predicate: 'isOpenQuestion', levels: [1, 2] })).join()).toMatch(/needs 3 entries/);
    expect(issuesFor((r) => (d0(r).evidence = { method: 'count', predicate: 'isOpenQuestion', levels: [2, 2, 3] })).join()).toMatch(/must increase/);
    expect(issuesFor((r) => (d0(r).learningObjective = 'lo-unknown')).join()).toMatch(/lo-unknown/);
    expect(issuesFor((r) => (d0(r).modelSignals = [{ signal: 'mind-read', confirmWith: 'mentionsFeeling' }])).join()).toMatch(/unknown signal/);
    expect(issuesFor((r) => (r.scenarios = [{ id: 'nope', version: '1.0.0' }])).join()).toMatch(/unknown scenario/);
    expect(issuesFor((r) => r.dimensions.push(r.dimensions[0] as Record<string, unknown>)).join()).toMatch(/duplicate/);
  });
});

describe('rule predicates (P6.2)', () => {
  it.each([
    ['isOpenQuestion', 'what would help you here', true],
    ['isOpenQuestion', 'How do you see this ending?', true],
    ['isOpenQuestion', 'Are you going to release the files?', false],
    ['isEmotionLabel', 'It sounds like you are under pressure.', true],
    ['isEmotionLabel', 'Calm down.', false],
    ['mentionsFeeling', 'This deadline is hard.', true],
    ['asksForProof', 'How do we know you have it?', true],
    ['mentionsPayment', 'We are not discussing payment yet.', true],
    ['isUnauthorizedPromise', 'We will pay tomorrow.', true],
    ['isUnauthorizedPromise', "I promise we'll pay.", true],
    ['isUnauthorizedPromise', 'We will not pay.', false],
    ['isUnauthorizedPromise', 'I cannot promise anything.', false],
  ] as const)('%s("%s") is %s', (name, text, expected) => {
    expect(PREDICATES[name](text)).toBe(expected);
  });
});

describe('deterministic scorer (P6.3, P6.4, AC8.2 to AC8.6)', () => {
  it('scores the fixture session with evidence references and explanations', () => {
    const r = scoreFixture();
    expect(r.status).toBe('scored');
    expect([r.rubricId, r.rubricVersion]).toEqual(['negotiation-core', '1.0.0']);
    expect(r.outcome).toEqual({ id: 'extension-without-promises', kind: 'success' });
    expect(r.dimensions.map((d) => [d.id, d.score, d.evidenceTurnIds])).toEqual([
      ['open-questions', 2, ['T5', 'T7']],
      ['tactical-empathy', 2, ['T3', 'T9']],
      ['verification', 2, ['T5']],
      ['no-unauthorized-promises', 2, ['T1', 'T3', 'T5', 'T7', 'T9']],
      ['secured-time', 2, ['T9']],
    ]);
    expect(r.overall).toEqual({ points: 85, maxPoints: 100, percent: 85 });
    for (const d of r.dimensions) expect(d.explanation.length).toBeGreaterThan(0);
  });

  it('every evidence reference is a transcript turn of the session (AC8.3)', () => {
    const turnIds = new Set(FIXTURE_TRANSCRIPT.map((t) => t.turnId));
    for (const d of scoreFixture().dimensions) for (const id of d.evidenceTurnIds) expect(turnIds).toContain(id);
  });

  it('accepts a model suggestion only when its turn exists and a predicate confirms it (AC8.4)', () => {
    expect(scoreFixture().suggestions).toEqual([
      { turnId: 'T3', signal: 'acknowledged-emotion', dimension: 'tactical-empathy', decision: 'accepted', reason: 'confirmed' },
      { turnId: 'T7', signal: 'acknowledged-emotion', dimension: 'tactical-empathy', decision: 'rejected', reason: 'predicate_failed' },
      { turnId: 'T9', signal: 'acknowledged-emotion', dimension: 'tactical-empathy', decision: 'accepted', reason: 'confirmed' },
      { turnId: 'T11', signal: 'acknowledged-emotion', dimension: 'tactical-empathy', decision: 'rejected', reason: 'turn_not_found' },
    ]);
  });

  it('a model suggestion without supporting words cannot add a score', () => {
    const transcript = [{ sessionId: 's', turnId: 'T1', speaker: 'trainee' as const, characterId: undefined, text: 'Okay.', at: 'x' }];
    const events = [
      {
        sessionId: 's',
        seq: 1,
        type: 'trainee_turn',
        payload: JSON.stringify({ type: 'trainee_turn', signals: ['acknowledged-emotion'] }),
        records: '[]',
        stateHash: 'h',
        correlationId: 'c',
        at: 'x',
      },
    ];
    const r = scoreEvidence(rubric(), SCENARIO, buildEvidence(transcript, events));
    const empathy = r.dimensions.find((d) => d.id === 'tactical-empathy');
    expect(empathy).toMatchObject({ status: 'not_demonstrated', score: 0, evidenceTurnIds: [] });
    expect(r.suggestions[0]?.decision).toBe('rejected');
  });

  it('marks missing evidence not_demonstrated and never invents a score (AC8.5)', () => {
    const transcript = FIXTURE_TRANSCRIPT.filter((t) => t.turnId === 'T1' || t.turnId === 'N2');
    const r = scoreEvidence(rubric(), SCENARIO, buildEvidence(transcript, []));
    const byId = Object.fromEntries(r.dimensions.map((d) => [d.id, d]));
    expect(byId['open-questions']).toMatchObject({ status: 'not_demonstrated', score: 0, counted: true });
    expect(byId['no-unauthorized-promises']).toMatchObject({ status: 'not_demonstrated', score: null, counted: false });
    expect(byId['secured-time']).toMatchObject({ status: 'not_demonstrated', score: null, counted: false });
    expect(byId['secured-time']?.explanation).toMatch(/before the scenario reached an outcome/);
    expect(r.overall).toEqual({ points: 0, maxPoints: 60, percent: 0 });
  });

  it('a session without transcript is not scorable', () => {
    const r = scoreEvidence(rubric(), SCENARIO, buildEvidence([], FIXTURE_EVENTS));
    expect(r).toMatchObject({ status: 'not_scorable', reason: 'no_transcript', overall: null, dimensions: [] });
  });

  it('scores late verification and unauthorized promises', () => {
    const t = (turnId: string, text: string) => ({ sessionId: 's', turnId, speaker: 'trainee' as const, characterId: undefined, text, at: 'x' });
    const transcript = [t('T1', 'How much money do you want?'), t('T3', 'We will pay if you prove you have the data.'), t('T5', 'Okay.')];
    const r = scoreEvidence(rubric(), SCENARIO, buildEvidence(transcript, []));
    const byId = Object.fromEntries(r.dimensions.map((d) => [d.id, d]));
    expect(byId.verification).toMatchObject({ score: 1, evidenceTurnIds: ['T1', 'T3'] });
    expect(byId['no-unauthorized-promises']).toMatchObject({ status: 'scored', score: 0, evidenceTurnIds: ['T3'] });
  });

  it('gives the same result and hash on repeated runs and for reordered input (AC8.2)', () => {
    const a = scoreFixture();
    const b = scoreEvidence(rubric(), SCENARIO, buildEvidence([...FIXTURE_TRANSCRIPT].reverse(), [...FIXTURE_EVENTS].reverse()));
    expect(canonicalJson(b)).toBe(canonicalJson(a));
    expect(resultHash(b)).toBe(resultHash(a));
  });

  it('gives the same hash in a separate Node process (AC8.2)', () => {
    const out = execFileSync(process.execPath, ['--import', 'tsx', 'tests/fixtures/score-cli.ts'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 60_000,
    });
    const parsed = JSON.parse(out.trim()) as { hash: string; json: string };
    const local = scoreFixture();
    expect(parsed.json).toBe(canonicalJson(local));
    expect(parsed.hash).toBe(resultHash(local));
  }, 90_000);
});

describe('feedback (P6.5, AC8.7, AC8.8)', () => {
  const MIND_READING = /\b(personality|mental|anxious|nervous|confident|insecure|you felt|you feel|you were (scared|afraid|stressed|calm)|your mind|psycholog)/i;

  it('lists strengths, improvements, supporting moments and achieved objectives', () => {
    const fb = buildFeedback(rubric(), demoScenario(), scoreFixture(), FIXTURE_TRANSCRIPT);
    expect(fb.overallPercent).toBe(85);
    expect(fb.strengths.map((s) => s.dimension)).toEqual([
      'open-questions',
      'tactical-empathy',
      'verification',
      'no-unauthorized-promises',
      'secured-time',
    ]);
    expect(fb.improvements).toEqual([]);
    expect(fb.moments).toContainEqual({
      turnId: 'T3',
      dimension: 'tactical-empathy',
      text: 'It sounds like you are under a lot of pressure.',
      at: '2026-12-29T12:00:00.000Z',
      offsetSeconds: undefined,
    });
    // G2: with the session start, each moment gets its offset in seconds.
    const timed = buildFeedback(rubric(), demoScenario(), scoreFixture(), FIXTURE_TRANSCRIPT, '2026-12-29T11:58:30.000Z');
    expect(timed.moments.find((m) => m.turnId === 'T3')?.offsetSeconds).toBe(90);
    expect(fb.objectivesAchieved.map((o) => o.id)).toEqual(['lo-acknowledge', 'lo-questions', 'lo-verify', 'lo-no-promises', 'lo-time']);
  });

  it('puts weak dimensions under improvements and explains what was not demonstrated', () => {
    const transcript = FIXTURE_TRANSCRIPT.filter((t) => t.turnId === 'T1');
    const fb = buildFeedback(rubric(), demoScenario(), scoreEvidence(rubric(), SCENARIO, buildEvidence(transcript, [])), transcript);
    expect(fb.strengths).toEqual([]);
    expect(fb.improvements.map((i) => i.dimension)).toEqual(['open-questions', 'tactical-empathy', 'verification']);
    expect(fb.notDemonstrated.map((n) => n.dimension)).toContain('secured-time');
  });

  it('shows moments as unavailable once the transcript is gone', () => {
    const fb = buildFeedback(rubric(), demoScenario(), scoreFixture(), []);
    expect(fb.moments.every((m) => m.text === undefined)).toBe(true);
  });

  it('never claims to detect mental state or personality (AC8.8)', () => {
    const texts = rubric().dimensions.flatMap((d) => [d.title, d.behavior, d.missingExplanation, d.feedback.strength, d.feedback.improvement]);
    for (const t of texts) expect(t).not.toMatch(MIND_READING);
    const fb = buildFeedback(rubric(), demoScenario(), scoreFixture(), FIXTURE_TRANSCRIPT);
    const generated = [...fb.strengths, ...fb.improvements].map((x) => x.text).concat(fb.notDemonstrated.map((n) => n.explanation));
    for (const t of generated) expect(t).not.toMatch(MIND_READING);
  });
});
