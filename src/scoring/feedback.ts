import type { ScenarioDefinition } from '../scenarios/schema.js';
import type { TranscriptTurn } from '../store/types.js';
import type { Rubric } from './rubric.js';
import type { ScoreResult } from './scorer.js';

/**
 * Trainee feedback (AC8.7). Text comes from the rubric's fixed feedback lines, so it describes
 * behavior and never claims to know the trainee's mental state or personality (AC8.8).
 * Supporting moments are read from the transcript at view time; the stored score holds turn ids
 * only, so a score never keeps speech longer than the transcript retention.
 */
export interface FeedbackItem {
  dimension: string;
  title: string;
  text: string;
  turnIds: string[];
}

export interface Feedback {
  status: ScoreResult['status'];
  overallPercent: number | null;
  strengths: FeedbackItem[];
  improvements: FeedbackItem[];
  moments: { turnId: string; dimension: string; text: string | undefined }[];
  objectivesAchieved: { id: string; description: string }[];
  notDemonstrated: { dimension: string; explanation: string }[];
}

/** At most this many supporting moments per dimension. */
const MOMENTS_PER_DIMENSION = 2;

export function buildFeedback(rubric: Rubric, def: ScenarioDefinition, result: ScoreResult, transcript: readonly TranscriptTurn[]): Feedback {
  const byTurn = new Map(transcript.map((t) => [t.turnId, t.text]));
  const strengths: FeedbackItem[] = [];
  const improvements: FeedbackItem[] = [];
  const moments: Feedback['moments'] = [];
  const notDemonstrated: Feedback['notDemonstrated'] = [];

  for (const d of result.dimensions) {
    const spec = rubric.dimensions.find((x) => x.id === d.id);
    if (!spec) continue;
    if (d.status === 'not_demonstrated') notDemonstrated.push({ dimension: d.id, explanation: d.explanation });
    if (d.achieved) {
      strengths.push({ dimension: d.id, title: d.title, text: spec.feedback.strength, turnIds: d.evidenceTurnIds });
    } else if (d.counted) {
      improvements.push({ dimension: d.id, title: d.title, text: spec.feedback.improvement, turnIds: d.evidenceTurnIds });
    }
    for (const turnId of d.evidenceTurnIds.slice(0, MOMENTS_PER_DIMENSION)) {
      moments.push({ turnId, dimension: d.id, text: byTurn.get(turnId) });
    }
  }

  const objectivesAchieved = def.learningObjectives
    .filter((o) => result.dimensions.some((d) => d.learningObjective === o.id && d.achieved))
    .map((o) => ({ id: o.id, description: o.description }));

  return {
    status: result.status,
    overallPercent: result.overall?.percent ?? null,
    strengths,
    improvements,
    moments,
    objectivesAchieved,
    notDemonstrated,
  };
}
