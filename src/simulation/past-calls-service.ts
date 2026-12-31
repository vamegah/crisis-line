import { buildPastCallsNote, EXCLUDED_END_REASONS, PAST_CALLS_DESCRIBED, readScore, type PastCall } from '../memory/past-calls.js';
import type { PrivacyRepository, ScoreRepository, SessionRecord, TenantContext } from '../store/types.js';
import { isTerminal } from './lifecycle.js';

/**
 * Loads past-call memory for a session (task M1, decision 0017). Reads only the tenant's own
 * records for the session's trainee: earlier, finished sessions of the same scenario (any
 * version) and their latest score. Calls without a trainee have no memory.
 */
export class PastCallsService {
  constructor(private readonly store: Pick<PrivacyRepository, 'listSessionsByTrainee'> & Pick<ScoreRepository, 'listScoresByTrainee'>) {}

  async load(ctx: TenantContext, session: SessionRecord): Promise<{ note: string | undefined; earlierCalls: number }> {
    const traineeId = session.traineeId;
    if (traineeId === undefined) return { note: undefined, earlierCalls: 0 };
    const earlier = (await this.store.listSessionsByTrainee(ctx, traineeId))
      .filter(
        (s) =>
          s.id !== session.id &&
          s.scenarioId === session.scenarioId &&
          isTerminal(s.status) &&
          s.createdAt <= session.createdAt &&
          !EXCLUDED_END_REASONS.has(s.endReason ?? '') &&
          s.status !== 'SAFETY_STOPPED',
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    if (earlier.length === 0) return { note: undefined, earlierCalls: 0 };

    const wanted = new Set(earlier.slice(0, PAST_CALLS_DESCRIBED).map((s) => s.id));
    // Oldest first, so the last record per session is its latest score (a re-score supersedes).
    const latestScore = new Map<string, string>();
    for (const score of await this.store.listScoresByTrainee(ctx, traineeId)) {
      if (wanted.has(score.sessionId)) latestScore.set(score.sessionId, score.result);
    }
    const calls: PastCall[] = earlier.slice(0, PAST_CALLS_DESCRIBED).map((s) => {
      const result = latestScore.get(s.id);
      return { endReason: s.endReason, ...(result === undefined ? { outcome: undefined, achieved: [], missed: [] } : readScore(result)) };
    });
    return { note: buildPastCallsNote(calls, earlier.length), earlierCalls: earlier.length };
  }
}
