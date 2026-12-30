import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { Clock, Timers } from '../simulation/session-service.js';
import { isTerminal } from '../simulation/lifecycle.js';
import type { PrivacyRepository, PurgeCounts, SessionRepository, TenantContext, TraineeDeletionCounts } from '../store/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Retention in days. CORE reads it from env for the single configured tenant (R7.4). */
export interface RetentionPolicy {
  transcriptDays: number;
  auditDays: number;
  scoreDays: number;
}

export interface RetentionServiceDeps {
  repo: SessionRepository & PrivacyRepository;
  clock: Clock;
  logger: Logger;
  /** Policy per tenant (G10: from tenant settings). Returning undefined skips the tenant. */
  policyFor: (ctx: TenantContext) => RetentionPolicy | undefined | Promise<RetentionPolicy | undefined>;
}

export type TraineeDeletionResult =
  | { deleted: true; counts: TraineeDeletionCounts }
  | { deleted: false; reason: 'not_found' | 'active_session' };

/**
 * Retention purge (R7.4) and trainee deletion (R7.5). Both write an audit entry with ids and
 * counts only. The purge entry is written after the purge, so it is never purged by its own run.
 */
export class RetentionService {
  constructor(private readonly deps: RetentionServiceDeps) {}

  async purge(ctx: TenantContext, actor = 'system:retention'): Promise<PurgeCounts | undefined> {
    const policy = await this.deps.policyFor(ctx);
    if (!policy) return undefined;
    const correlationId = `job-retention-${randomUUID()}`;
    const now = this.deps.clock.now();
    const iso = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
    const counts = await this.deps.repo.purgeExpired(ctx, {
      transcriptsBefore: iso(policy.transcriptDays),
      auditBefore: iso(policy.auditDays),
      scoresBefore: iso(policy.scoreDays),
    });
    await this.deps.repo.appendAudit(ctx, {
      actor,
      action: 'retention.purge',
      target: `tenant:${ctx.tenantId}`,
      details: JSON.stringify({ ...counts, ...policy }),
      correlationId,
      at: now.toISOString(),
    });
    this.deps.logger.info({ correlationId, tenantId: ctx.tenantId, ...counts }, 'retention purge finished');
    return counts;
  }

  /**
   * Deletes a trainee and everything recorded for their sessions. Refused while one of their
   * sessions is still live, so a running call cannot write into deleted records.
   */
  async deleteTrainee(
    ctx: TenantContext,
    traineeId: string,
    actor: string,
    correlationId = `job-deletion-${randomUUID()}`,
  ): Promise<TraineeDeletionResult> {
    const trainee = await this.deps.repo.findTrainee(ctx, traineeId);
    if (!trainee) return { deleted: false, reason: 'not_found' };
    const sessions = await this.deps.repo.listSessionsByTrainee(ctx, traineeId);
    if (sessions.some((s) => !isTerminal(s.status))) return { deleted: false, reason: 'active_session' };
    const counts = await this.deps.repo.deleteTrainee(ctx, traineeId);
    await this.deps.repo.appendAudit(ctx, {
      actor,
      action: 'trainee.deleted',
      target: `trainee:${traineeId}`,
      details: JSON.stringify(counts),
      correlationId,
      at: this.deps.clock.now().toISOString(),
    });
    this.deps.logger.info({ correlationId, traineeId, ...counts }, 'trainee deleted');
    return { deleted: true, counts };
  }

  /** Runs the purge now and then every `intervalMs`. Returns a stop function. */
  schedule(ctx: TenantContext, timers: Timers, intervalMs: number): () => void {
    return this.scheduleAll(() => Promise.resolve([ctx]), timers, intervalMs);
  }

  /**
   * G10: like `schedule`, for every tenant `tenants()` returns at each run. One tenant's failure
   * is logged and does not stop the others.
   */
  scheduleAll(tenants: () => Promise<TenantContext[]>, timers: Timers, intervalMs: number): () => void {
    let handle: unknown;
    let stopped = false;
    const purgeAll = async () => {
      for (const ctx of await tenants()) {
        await this.purge(ctx).catch((err: unknown) => {
          this.deps.logger.error({ err, tenantId: ctx.tenantId, correlationId: `job-retention-${randomUUID()}` }, 'retention purge failed');
        });
      }
    };
    const run = () => {
      purgeAll()
        .catch((err: unknown) => {
          this.deps.logger.error({ err, correlationId: `job-retention-${randomUUID()}` }, 'retention purge failed');
        })
        .finally(() => {
          if (!stopped) handle = timers.setTimeout(run, intervalMs);
        });
    };
    run();
    return () => {
      stopped = true;
      if (handle !== undefined) timers.clearTimeout(handle);
    };
  }
}
