import type { Logger } from 'pino';
import type { ScenarioRegistry } from '../scenarios/registry.js';
import type { Clock } from '../simulation/session-service.js';
import type { ScoreRecord, Store, TenantContext } from '../store/types.js';
import { buildEvidence } from './evidence.js';
import { buildFeedback, type Feedback } from './feedback.js';
import type { RubricRegistry } from './rubric.js';
import { canonicalJson, resultHash, scoreEvidence, type ScoreResult } from './scorer.js';

export interface ScoringServiceDeps {
  repo: Store;
  scenarios: ScenarioRegistry;
  rubrics: RubricRegistry;
  clock: Clock;
  newId: () => string;
  logger: Logger;
}

export type ScoreRequest =
  | { reason: 'session_end' }
  | { reason: 'rescore'; actor: string; rubric?: { id: string; version: string } };

/**
 * Loads stored evidence, runs the pure scorer, and appends a score record (R8).
 * - Only the consented, redacted transcript is used. Without consent the record is
 *   `not_scorable` with reason `no_transcript`.
 * - Scoring at session end is idempotent: a session already scored is not scored again.
 * - A re-score appends a new record that names the one it supersedes, plus an audit entry (AC8.9).
 */
export class ScoringService {
  constructor(private readonly deps: ScoringServiceDeps) {}

  async scoreSession(ctx: TenantContext, sessionId: string, req: ScoreRequest): Promise<ScoreRecord | undefined> {
    const { repo } = this.deps;
    const session = await repo.findById(ctx, sessionId);
    if (!session) return undefined;
    const log = this.deps.logger.child({ correlationId: session.correlationId, sessionId });
    const previous = (await repo.listScores(ctx, sessionId)).at(-1);
    if (req.reason === 'session_end' && previous) return previous;

    const rubric =
      req.reason === 'rescore' && req.rubric
        ? this.deps.rubrics.get(req.rubric.id, req.rubric.version)
        : this.deps.rubrics.forScenario(session.scenarioId, session.scenarioVersion);
    if (!rubric) {
      log.warn({ scenarioId: session.scenarioId, scenarioVersion: session.scenarioVersion }, 'no rubric for scenario; session not scored');
      return undefined;
    }
    if (!rubric.scenarios.some((s) => s.id === session.scenarioId && s.version === session.scenarioVersion)) {
      log.warn({ rubricId: rubric.id, rubricVersion: rubric.version }, 'rubric does not apply to this scenario version');
      return undefined;
    }

    const transcript = session.consentStatus === 'granted' ? await repo.listTranscript(ctx, sessionId) : [];
    const events = await repo.listScenarioEvents(ctx, sessionId);
    const result = scoreEvidence(rubric, { id: session.scenarioId, version: session.scenarioVersion }, buildEvidence(transcript, events));
    const record: ScoreRecord = {
      id: this.deps.newId(),
      sessionId,
      traineeId: session.traineeId,
      rubricId: rubric.id,
      rubricVersion: rubric.version,
      status: result.status,
      overallPercent: result.overall?.percent,
      result: canonicalJson(result),
      resultHash: resultHash(result),
      reason: req.reason,
      supersedes: previous?.id,
      correlationId: session.correlationId,
      calculatedAt: this.deps.clock.now().toISOString(),
    };
    await repo.appendScore(ctx, record);
    if (req.reason === 'rescore') {
      await repo.appendAudit(ctx, {
        actor: req.actor,
        action: 'score.rescored',
        target: `session:${sessionId}`,
        details: JSON.stringify({ scoreId: record.id, supersedes: record.supersedes ?? null, rubricId: rubric.id, rubricVersion: rubric.version }),
        correlationId: session.correlationId,
        at: record.calculatedAt,
      });
    }
    const rejected = result.suggestions.filter((s) => s.decision === 'rejected').length;
    log.info(
      { scoreId: record.id, status: record.status, overallPercent: record.overallPercent, rubricVersion: rubric.version, rejectedSuggestions: rejected },
      'session scored',
    );
    return record;
  }

  /** Feedback for a stored score, with supporting moments read from the current transcript. */
  async feedback(ctx: TenantContext, scoreId: string): Promise<Feedback | undefined> {
    const { repo } = this.deps;
    const record = await repo.getScore(ctx, scoreId);
    if (!record) return undefined;
    const session = await repo.findById(ctx, record.sessionId);
    const rubric = this.deps.rubrics.get(record.rubricId, record.rubricVersion);
    const def = session ? this.deps.scenarios.get(session.scenarioId, session.scenarioVersion) : undefined;
    if (!session || !rubric || !def) return undefined;
    const transcript = session.consentStatus === 'granted' ? await repo.listTranscript(ctx, session.id) : [];
    return buildFeedback(rubric, def, JSON.parse(record.result) as ScoreResult, transcript, session.createdAt);
  }
}
