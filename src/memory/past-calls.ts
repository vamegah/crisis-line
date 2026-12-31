import { z } from 'zod';

/**
 * Past-call memory (task M1, decision 0017). Characters may know how a trainee's earlier calls
 * in the same scenario went: how they ended and which rubric behaviors were shown or missed.
 * Never words from those calls, never hidden facts. Built from records that already exist
 * (sessions and scores), so their retention and trainee deletion apply unchanged. Pure.
 */

export interface PastCall {
  /** How the session ended, as stored (`endReason`). */
  endReason: string | undefined;
  /** Outcome from the latest score of the session, when it was scored. */
  outcome: 'success' | 'partial' | 'failure' | undefined;
  /** Rubric dimension titles the trainee showed. */
  achieved: string[];
  /** Rubric dimension titles the trainee did not show. */
  missed: string[];
}

/** Ends that the characters must not bring up: a possible real emergency. */
export const EXCLUDED_END_REASONS: ReadonlySet<string> = new Set(['emergency_indicator']);

/** How many earlier calls are described. Owner choice, decision 0017. */
export const PAST_CALLS_DESCRIBED = 3;

const ScoreResultShape = z.object({
  status: z.enum(['scored', 'not_scorable']),
  outcome: z.object({ kind: z.enum(['success', 'partial', 'failure']) }).nullable(),
  dimensions: z.array(z.object({ title: z.string().min(1).max(120), status: z.string(), achieved: z.boolean() })),
});

/** Reads the parts of a stored score result that memory uses. Anything unexpected gives nothing. */
export function readScore(resultJson: string): Pick<PastCall, 'outcome' | 'achieved' | 'missed'> {
  let parsed;
  try {
    parsed = ScoreResultShape.safeParse(JSON.parse(resultJson));
  } catch {
    return { outcome: undefined, achieved: [], missed: [] };
  }
  if (!parsed.success || parsed.data.status !== 'scored') return { outcome: undefined, achieved: [], missed: [] };
  const dims = parsed.data.dimensions;
  return {
    outcome: parsed.data.outcome?.kind,
    achieved: dims.filter((d) => d.achieved).map((d) => d.title),
    missed: dims.filter((d) => !d.achieved).map((d) => d.title),
  };
}

function howItEnded(call: PastCall): string {
  if (call.outcome === 'success') return 'it ended well for them';
  if (call.outcome === 'partial') return 'it ended with a partial result';
  if (call.outcome === 'failure') return 'it ended badly for them';
  const reason = call.endReason ?? '';
  if (reason === 'scenario_completed') return 'it reached an ending';
  if (reason === 'stop_phrase') return 'they stopped the exercise early';
  if (reason === 'silence_timeout') return 'they went quiet and the call ended';
  if (reason === 'max_duration') return 'it ran out of time';
  return 'the call ended before any result';
}

/**
 * Prompt section for the character, or undefined when there is nothing to remember.
 * `calls` are newest first; `total` counts every earlier call in the scenario.
 */
export function buildPastCallsNote(calls: readonly PastCall[], total: number): string | undefined {
  const shown = calls.slice(0, PAST_CALLS_DESCRIBED);
  const [latest, ...older] = shown;
  if (latest === undefined || total < 1) return undefined;
  const lines = [
    `EARLIER PRACTICE CALLS FROM THIS CALLER (same scenario). These are facts about how the calls went, not things that were said. You may refer to them briefly and in character if it fits. They do not change what you know or may reveal now.`,
    `- Earlier calls: ${String(total)}.`,
  ];
  let detail = `- Most recent: ${howItEnded(latest)}.`;
  if (latest.achieved.length > 0) detail += ` They did well at: ${latest.achieved.join(', ')}.`;
  if (latest.missed.length > 0) detail += ` They did not manage: ${latest.missed.join(', ')}.`;
  lines.push(detail);
  for (const call of older) lines.push(`- Before that: ${howItEnded(call)}.`);
  return lines.join('\n');
}
