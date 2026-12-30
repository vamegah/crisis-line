import type { ScenarioRegistry } from '../scenarios/registry.js';
import type { Feedback } from '../scoring/feedback.js';
import type { ScoreResult } from '../scoring/scorer.js';
import type { ScoringService } from '../scoring/service.js';
import { isTerminal } from '../simulation/lifecycle.js';
import type { ScoreRecord, SessionRecord, Store, TenantContext } from '../store/types.js';
import { inScope, sessionVisible, type TraineeScope } from '../admin/rbac.js';

/** Every report and view carries this label (AC2.4). */
export const SIMULATION_LABEL = 'SIMULATION';

export interface ReportServiceDeps {
  repo: Store;
  scenarios: ScenarioRegistry;
  scoring: ScoringService;
}

export interface SessionSummaryRow {
  id: string;
  createdAt: string;
  status: string;
  scenario: { id: string; version: string };
  traineeId: string | undefined;
  consentStatus: string;
  latestScore: { status: string; overallPercent: number | undefined; rubricVersion: string } | undefined;
}

export interface ScenarioMetrics {
  scenario: { id: string; version: string; title: string | undefined };
  /** Finished sessions (terminal status). */
  sessions: number;
  /** Finished sessions whose scenario reached an outcome. */
  completed: number;
  completionRatePercent: number | null;
  /** Finished sessions whose latest score has status `scored`. */
  scored: number;
  /** Mean of the latest scored overall percent per session. */
  averageScorePercent: number | null;
  /** Rubric items most often not achieved, over the latest scored result per session (G1). */
  missedItems: MissedItem[];
}

export interface MissedItem {
  dimension: string;
  title: string;
  /** Scored sessions where this dimension counted toward the total. */
  assessed: number;
  /** Of those, sessions where the learning objective was not achieved. */
  missed: number;
  missedPercent: number;
}

/** Counts, per rubric dimension, how often it counted and was not achieved. Most missed first. */
export function missedItems(results: readonly ScoreResult[]): MissedItem[] {
  const by = new Map<string, MissedItem>();
  for (const r of results) {
    if (r.status !== 'scored') continue;
    for (const d of r.dimensions) {
      if (!d.counted) continue;
      const item = by.get(d.id) ?? { dimension: d.id, title: d.title, assessed: 0, missed: 0, missedPercent: 0 };
      item.assessed += 1;
      if (!d.achieved) item.missed += 1;
      by.set(d.id, item);
    }
  }
  return [...by.values()]
    .map((i) => ({ ...i, missedPercent: round1((i.missed / i.assessed) * 100) }))
    .sort((a, b) => b.missed - a.missed || b.missedPercent - a.missedPercent || (a.dimension < b.dimension ? -1 : 1));
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/** True if any stored scenario event recorded an outcome. Also used for assignment completion (G6). */
export function hasOutcome(recordsJson: readonly string[]): boolean {
  return recordsJson.some((r) => (JSON.parse(r) as { kind?: unknown }[]).some((x) => x.kind === 'outcome'));
}

/**
 * Read model for the dashboard (R9). All data access is tenant-scoped by the principal's tenant
 * and filtered by the caller's trainee scope before anything is returned.
 */
export class ReportService {
  constructor(private readonly deps: ReportServiceDeps) {}

  private latestScore(scores: readonly ScoreRecord[]): ScoreRecord | undefined {
    return scores.at(-1);
  }

  async listSessions(ctx: TenantContext, scope: TraineeScope): Promise<SessionSummaryRow[]> {
    const sessions = (await this.deps.repo.listSessions(ctx)).filter((s) => sessionVisible(scope, s));
    const rows: SessionSummaryRow[] = [];
    for (const s of sessions) {
      const latest = this.latestScore(await this.deps.repo.listScores(ctx, s.id));
      rows.push({
        id: s.id,
        createdAt: s.createdAt,
        status: s.status,
        scenario: { id: s.scenarioId, version: s.scenarioVersion },
        traineeId: s.traineeId,
        consentStatus: s.consentStatus,
        latestScore: latest ? { status: latest.status, overallPercent: latest.overallPercent, rubricVersion: latest.rubricVersion } : undefined,
      });
    }
    return rows;
  }

  /** Undefined when the session does not exist in the tenant or is outside the caller's scope. */
  async sessionView(ctx: TenantContext, scope: TraineeScope, sessionId: string) {
    const { repo } = this.deps;
    const s = await repo.findById(ctx, sessionId);
    if (!s || !sessionVisible(scope, s)) return undefined;
    const def = this.deps.scenarios.get(s.scenarioId, s.scenarioVersion);
    const lifecycle = await repo.listEvents(ctx, s.id);
    const events = await repo.listScenarioEvents(ctx, s.id);
    const handoffs: { seq: number; at: string; kind: string; detail: Record<string, unknown> }[] = [];
    let outcome: { id: unknown; kind: unknown } | null = null;
    for (const e of events) {
      for (const r of JSON.parse(e.records) as ({ kind: string } & Record<string, unknown>)[]) {
        if (r.kind.startsWith('handoff_')) {
          const detail = Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'kind' && k !== 'triggeringSeq'));
          handoffs.push({ seq: e.seq, at: e.at, kind: r.kind, detail });
        }
        if (r.kind === 'outcome' && outcome === null) outcome = { id: r.outcomeId, kind: r.outcomeKind };
      }
    }
    const transcript = s.consentStatus === 'granted' ? await repo.listTranscript(ctx, s.id) : [];
    const scores = await repo.listScores(ctx, s.id);
    const latest = this.latestScore(scores);
    let feedback: Feedback | undefined;
    if (latest) feedback = await this.deps.scoring.feedback(ctx, latest.id);
    return {
      label: SIMULATION_LABEL,
      session: {
        id: s.id,
        status: s.status,
        createdAt: s.createdAt,
        endedAt: s.endedAt,
        endReason: s.endReason,
        traineeId: s.traineeId,
        consentStatus: s.consentStatus,
        connectionCount: s.connectionCount,
      },
      // AC9.2: the exact scenario version the session ran.
      scenario: { id: s.scenarioId, version: s.scenarioVersion, title: def?.title },
      timeline: lifecycle.map((e) => ({ seq: e.seq, at: e.at, type: e.type, from: e.from, to: e.to, reason: e.reason })),
      handoffs,
      outcome,
      transcript: {
        available: transcript.length > 0,
        reason: s.consentStatus === 'granted' ? (transcript.length > 0 ? undefined : 'empty_or_purged') : `consent_${s.consentStatus}`,
        turns: transcript.map((t) => ({ turnId: t.turnId, speaker: t.speaker, characterId: t.characterId, text: t.text, at: t.at })),
      },
      scores: scores.map((r) => ({
        id: r.id,
        status: r.status,
        overallPercent: r.overallPercent,
        rubricId: r.rubricId,
        rubricVersion: r.rubricVersion,
        reason: r.reason,
        supersedes: r.supersedes,
        calculatedAt: r.calculatedAt,
      })),
      latestResult: latest ? (JSON.parse(latest.result) as ScoreResult) : undefined,
      feedback,
    };
  }

  /** Completion rate and average score per scenario version over finished, visible sessions (AC9.6). */
  async metrics(ctx: TenantContext, sessions: readonly SessionRecord[]): Promise<ScenarioMetrics[]> {
    const groups = new Map<string, SessionRecord[]>();
    for (const s of sessions) {
      if (!isTerminal(s.status)) continue;
      const key = `${s.scenarioId}@${s.scenarioVersion}`;
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    const out: ScenarioMetrics[] = [];
    for (const [, list] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const first = list[0];
      if (!first) continue;
      let completed = 0;
      const percents: number[] = [];
      const results: ScoreResult[] = [];
      for (const s of list) {
        const events = await this.deps.repo.listScenarioEvents(ctx, s.id);
        if (hasOutcome(events.map((e) => e.records))) completed += 1;
        const latest = this.latestScore(await this.deps.repo.listScores(ctx, s.id));
        if (latest?.status === 'scored' && latest.overallPercent !== undefined) percents.push(latest.overallPercent);
        if (latest?.status === 'scored') results.push(JSON.parse(latest.result) as ScoreResult);
      }
      out.push({
        scenario: { id: first.scenarioId, version: first.scenarioVersion, title: this.deps.scenarios.get(first.scenarioId, first.scenarioVersion)?.title },
        sessions: list.length,
        completed,
        completionRatePercent: round1((completed / list.length) * 100),
        scored: percents.length,
        averageScorePercent: percents.length === 0 ? null : round1(percents.reduce((a, b) => a + b, 0) / percents.length),
        missedItems: missedItems(results),
      });
    }
    return out;
  }

  async cohortReport(ctx: TenantContext, scope: TraineeScope) {
    const sessions = (await this.deps.repo.listSessions(ctx)).filter((s) => sessionVisible(scope, s));
    const trainees = new Set(sessions.map((s) => s.traineeId).filter((t): t is string => t !== undefined));
    return { label: SIMULATION_LABEL, trainees: trainees.size, scenarios: await this.metrics(ctx, sessions) };
  }

  /** Undefined when the trainee is outside the caller's scope. */
  async traineeReport(ctx: TenantContext, scope: TraineeScope, traineeId: string) {
    if (!inScope(scope, traineeId)) return undefined;
    const sessions = (await this.deps.repo.listSessions(ctx)).filter((s) => s.traineeId === traineeId);
    const history = (await this.deps.repo.listScoresByTrainee(ctx, traineeId)).map((r) => ({
      scoreId: r.id,
      sessionId: r.sessionId,
      status: r.status,
      overallPercent: r.overallPercent,
      rubricVersion: r.rubricVersion,
      reason: r.reason,
      calculatedAt: r.calculatedAt,
    }));
    return { label: SIMULATION_LABEL, traineeId, scenarios: await this.metrics(ctx, sessions), scoreHistory: history };
  }
}
