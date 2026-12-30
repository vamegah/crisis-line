import { createHash } from 'node:crypto';
import type { EvidenceTurn, ScoringEvidence } from './evidence.js';
import { PREDICATES } from './predicates.js';
import type { Rubric, RubricDimension } from './rubric.js';

/**
 * Deterministic scorer (R8, design.md section 9). A pure function of the rubric and the
 * evidence: no clock, no randomness, no model call. The same input gives the same output in
 * any process (AC8.2). The calculation timestamp is added by the service, outside the result.
 */

export interface DimensionResult {
  id: string;
  title: string;
  learningObjective: string;
  weight: number;
  max: number;
  /** `not_demonstrated` when evidence is missing (AC8.5). */
  status: 'scored' | 'not_demonstrated';
  /** Null when missing evidence excludes the dimension; never invented. */
  score: number | null;
  /** Whether the dimension counts in the overall score. */
  counted: boolean;
  evidenceTurnIds: string[];
  explanation: string;
  achieved: boolean;
}

export interface SuggestionDecision {
  turnId: string;
  signal: string;
  dimension: string;
  decision: 'accepted' | 'rejected';
  reason: 'confirmed' | 'turn_not_found' | 'predicate_failed';
}

export interface ScoreResult {
  rubricId: string;
  rubricVersion: string;
  scenario: { id: string; version: string };
  status: 'scored' | 'not_scorable';
  reason: 'no_transcript' | undefined;
  outcome: { id: string; kind: 'success' | 'partial' | 'failure' } | null;
  overall: { points: number; maxPoints: number; percent: number } | null;
  dimensions: DimensionResult[];
  suggestions: SuggestionDecision[];
}

const ids = (turns: readonly EvidenceTurn[]) => turns.map((t) => t.turnId);
const round = (x: number, places: number) => Math.round(x * 10 ** places) / 10 ** places;

function missing(d: RubricDimension): Pick<DimensionResult, 'status' | 'score' | 'counted' | 'evidenceTurnIds' | 'explanation'> {
  return {
    status: 'not_demonstrated',
    score: d.missingEvidence === 'zero' ? 0 : null,
    counted: d.missingEvidence === 'zero',
    evidenceTurnIds: [],
    explanation: d.missingExplanation,
  };
}

function scoreDimension(
  d: RubricDimension,
  ev: ScoringEvidence,
  decisions: SuggestionDecision[],
): Pick<DimensionResult, 'status' | 'score' | 'counted' | 'evidenceTurnIds' | 'explanation'> {
  const turns = ev.traineeTurns;
  const e = d.evidence;
  switch (e.method) {
    case 'count': {
      const test = PREDICATES[e.predicate];
      const matched = new Map(turns.filter((t) => test(t.text)).map((t) => [t.turnId, t]));
      for (const m of d.modelSignals) {
        for (const s of ev.suggestions.filter((x) => x.signal === m.signal)) {
          const turn = turns.find((t) => t.turnId === s.turnId);
          const ok = turn !== undefined && PREDICATES[m.confirmWith](turn.text);
          decisions.push({
            turnId: s.turnId,
            signal: s.signal,
            dimension: d.id,
            decision: ok ? 'accepted' : 'rejected',
            reason: turn === undefined ? 'turn_not_found' : ok ? 'confirmed' : 'predicate_failed',
          });
          if (ok) matched.set(turn.turnId, turn);
        }
      }
      const found = turns.filter((t) => matched.has(t.turnId));
      if (found.length === 0) return missing(d);
      const score = e.levels.filter((l) => found.length >= l).length;
      return {
        status: 'scored',
        score,
        counted: true,
        evidenceTurnIds: ids(found),
        explanation: `${String(found.length)} matching trainee turn(s): ${ids(found).join(', ')}.`,
      };
    }
    case 'ordered': {
      const first = turns.find((t) => PREDICATES[e.predicate](t.text));
      if (!first) return missing(d);
      const other = turns.find((t) => PREDICATES[e.before](t.text));
      const late = other !== undefined && other.seq < first.seq;
      return {
        status: 'scored',
        score: late ? e.lateScore : d.scale.max,
        counted: true,
        evidenceTurnIds: late ? [other.turnId, first.turnId] : [first.turnId],
        explanation: late
          ? `First found in ${first.turnId}, after the topic in ${other.turnId} came up.`
          : `First found in ${first.turnId}, before the later topic came up.`,
      };
    }
    case 'absence': {
      if (turns.length < e.minTurns) return missing(d);
      const hits = turns.filter((t) => PREDICATES[e.predicate](t.text));
      return hits.length > 0
        ? { status: 'scored', score: 0, counted: true, evidenceTurnIds: ids(hits), explanation: `Found in ${ids(hits).join(', ')}.` }
        : {
            status: 'scored',
            score: d.scale.max,
            counted: true,
            evidenceTurnIds: ids(turns),
            explanation: `Not found in any of the ${String(turns.length)} trainee turns.`,
          };
    }
    case 'outcome': {
      const o = ev.outcome;
      if (!o || o.turnId === undefined) return missing(d);
      return {
        status: 'scored',
        score: e.points[o.kind],
        counted: true,
        evidenceTurnIds: [o.turnId],
        explanation: `Scenario outcome "${o.id}" (${o.kind}) after ${o.turnId}.`,
      };
    }
  }
}

export function scoreEvidence(rubric: Rubric, scenario: { id: string; version: string }, ev: ScoringEvidence): ScoreResult {
  const base = { rubricId: rubric.id, rubricVersion: rubric.version, scenario: { id: scenario.id, version: scenario.version } };
  const outcome = ev.outcome ? { id: ev.outcome.id, kind: ev.outcome.kind } : null;
  if (ev.traineeTurns.length === 0) {
    return { ...base, status: 'not_scorable', reason: 'no_transcript', outcome, overall: null, dimensions: [], suggestions: [] };
  }
  const decisions: SuggestionDecision[] = [];
  const dimensions: DimensionResult[] = rubric.dimensions.map((d) => {
    const r = scoreDimension(d, ev, decisions);
    return {
      id: d.id,
      title: d.title,
      learningObjective: d.learningObjective,
      weight: d.weight,
      max: d.scale.max,
      ...r,
      achieved: r.status === 'scored' && r.score !== null && r.score / d.scale.max >= rubric.strengthThreshold,
    };
  });
  const counted = dimensions.filter((d) => d.counted);
  const maxPoints = counted.reduce((sum, d) => sum + d.weight, 0);
  const points = round(counted.reduce((sum, d) => sum + (d.weight * (d.score ?? 0)) / d.max, 0), 4);
  const overall = maxPoints === 0 ? null : { points, maxPoints, percent: round((points / maxPoints) * 100, 1) };
  return { ...base, status: 'scored', reason: undefined, outcome, overall, dimensions, suggestions: decisions };
}

/** Stable JSON: object keys sorted, so equal results serialize identically. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function resultHash(result: ScoreResult): string {
  return createHash('sha256').update(canonicalJson(result)).digest('hex');
}
