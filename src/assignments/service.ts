import type { Principal } from '../admin/auth.js';
import { hasOutcome } from '../reports/service.js';
import type { ScenarioRegistry } from '../scenarios/registry.js';
import type { Clock } from '../simulation/session-service.js';
import type { AssignmentRecord, SessionRecord, Store, TenantContext } from '../store/types.js';

/**
 * Scenario assignments (G6, decision 0009 Q15). A trainer or tenant admin assigns a published
 * scenario version to a cohort with a deadline. A trainee has completed it when one of their
 * sessions on that version reached a scenario outcome and ended before the deadline.
 * Completion is worked out when read; nothing extra is stored.
 */
export const MAX_DUE_DAYS = 365;

export interface AssignmentServiceDeps {
  store: Store;
  scenarios: ScenarioRegistry;
  publishedScenarios: ReadonlySet<string>;
  /** G10: scenario versions the tenant may assign; undefined means any published version. */
  assignableFor?: (ctx: TenantContext) => Promise<ReadonlySet<string> | undefined>;
  clock: Clock;
  newId: () => string;
}

export type CreateResult =
  | { ok: true; assignment: AssignmentRecord; created: boolean }
  | { ok: false; error: 'invalid'; issues: string[] }
  | { ok: false; error: 'not_found' };

export interface TraineeProgress {
  traineeId: string;
  completed: boolean;
  sessionId: string | undefined;
  completedAt: string | undefined;
}

export interface AssignmentView {
  id: string;
  cohortId: string;
  scenario: { id: string; version: string; title: string | undefined };
  dueAt: string;
  open: boolean;
  createdAt: string;
  traineeCount: number;
  completedCount: number;
  trainees: TraineeProgress[];
}

export class AssignmentService {
  constructor(private readonly deps: AssignmentServiceDeps) {}

  /** Cohorts a principal may assign to or see. Trainees see the cohorts they are in. */
  private async visibleCohorts(p: Principal): Promise<Set<string>> {
    const { store } = this.deps;
    const cohorts = await store.listCohorts(p.tenant);
    if (p.role === 'tenant_admin') return new Set(cohorts.map((c) => c.id));
    const out = new Set<string>();
    for (const c of cohorts) {
      const members = await store.listCohortMembers(p.tenant, c.id);
      const match =
        p.role === 'trainer'
          ? members.some((m) => m.kind === 'trainer' && m.memberId === p.userId)
          : p.role === 'trainee' && p.traineeId !== undefined && members.some((m) => m.kind === 'trainee' && m.memberId === p.traineeId);
      if (match) out.add(c.id);
    }
    return out;
  }

  async create(p: Principal, input: { cohortId: string; scenarioId: string; scenarioVersion: string; dueAt: Date }): Promise<CreateResult> {
    const { store, clock } = this.deps;
    if (!(await this.visibleCohorts(p)).has(input.cohortId)) return { ok: false, error: 'not_found' };
    const issues: string[] = [];
    const key = `${input.scenarioId}@${input.scenarioVersion}`;
    if (!this.deps.scenarios.get(input.scenarioId, input.scenarioVersion) || !this.deps.publishedScenarios.has(key)) {
      issues.push(`scenario ${key} is not a published scenario version`);
    } else {
      const allowed = await this.deps.assignableFor?.(p.tenant);
      if (allowed && !allowed.has(key)) issues.push(`scenario ${key} is not enabled for this tenant`);
    }
    const now = clock.now();
    if (input.dueAt.getTime() <= now.getTime()) issues.push('dueAt must be in the future');
    if (input.dueAt.getTime() > now.getTime() + MAX_DUE_DAYS * 86_400_000) issues.push(`dueAt must be within ${String(MAX_DUE_DAYS)} days`);
    if (issues.length > 0) return { ok: false, error: 'invalid', issues };

    const record: AssignmentRecord = {
      id: `asg-${this.deps.newId()}`,
      cohortId: input.cohortId,
      scenarioId: input.scenarioId,
      scenarioVersion: input.scenarioVersion,
      dueAt: input.dueAt.toISOString(),
      createdBy: `user:${p.userId}`,
      createdAt: now.toISOString(),
    };
    const r = await store.createAssignment(p.tenant, record);
    if (r.created) {
      await store.appendAudit(p.tenant, {
        actor: `user:${p.userId}`,
        action: 'assignment.created',
        target: `assignment:${r.assignment.id}`,
        details: JSON.stringify({ cohortId: r.assignment.cohortId, scenario: key, dueAt: r.assignment.dueAt }),
        correlationId: undefined,
        at: now.toISOString(),
      });
    }
    return { ok: true, assignment: r.assignment, created: r.created };
  }

  /** Assignments the principal may see, with per-trainee completion. Trainees see only themselves. */
  async list(p: Principal): Promise<AssignmentView[]> {
    const { store } = this.deps;
    const cohorts = await this.visibleCohorts(p);
    const now = this.deps.clock.now().getTime();
    const out: AssignmentView[] = [];
    for (const a of await store.listAssignments(p.tenant)) {
      if (!cohorts.has(a.cohortId)) continue;
      const memberIds = (await store.listCohortMembers(p.tenant, a.cohortId)).filter((m) => m.kind === 'trainee').map((m) => m.memberId);
      const traineeIds = p.role === 'trainee' ? memberIds.filter((id) => id === p.traineeId) : memberIds;
      const trainees: TraineeProgress[] = [];
      for (const traineeId of traineeIds) trainees.push(await this.progress(p.tenant, a, traineeId));
      out.push({
        id: a.id,
        cohortId: a.cohortId,
        scenario: { id: a.scenarioId, version: a.scenarioVersion, title: this.deps.scenarios.get(a.scenarioId, a.scenarioVersion)?.title },
        dueAt: a.dueAt,
        open: Date.parse(a.dueAt) > now,
        createdAt: a.createdAt,
        traineeCount: trainees.length,
        completedCount: trainees.filter((t) => t.completed).length,
        trainees,
      });
    }
    return out;
  }

  /** Open (not yet due) assignments the trainee has not completed. Used to skip the phone menu. */
  async openForTrainee(ctx: TenantContext, traineeId: string): Promise<AssignmentRecord[]> {
    const { store } = this.deps;
    const now = this.deps.clock.now().getTime();
    const out: AssignmentRecord[] = [];
    const assignments = (await store.listAssignments(ctx)).filter((a) => Date.parse(a.dueAt) > now);
    if (assignments.length === 0) return out;
    const myCohorts = new Set<string>();
    for (const c of await store.listCohorts(ctx)) {
      if ((await store.listCohortMembers(ctx, c.id)).some((m) => m.kind === 'trainee' && m.memberId === traineeId)) myCohorts.add(c.id);
    }
    for (const a of assignments) {
      if (myCohorts.has(a.cohortId) && !(await this.progress(ctx, a, traineeId)).completed) out.push(a);
    }
    return out;
  }

  private async progress(ctx: TenantContext, a: AssignmentRecord, traineeId: string): Promise<TraineeProgress> {
    const sessions = await this.deps.store.listSessionsByTrainee(ctx, traineeId);
    const due = Date.parse(a.dueAt);
    const candidates = sessions
      .filter((s): s is SessionRecord & { endedAt: string } => s.scenarioId === a.scenarioId && s.scenarioVersion === a.scenarioVersion && s.endedAt !== undefined)
      .filter((s) => Date.parse(s.endedAt) <= due)
      .sort((x, y) => (x.endedAt < y.endedAt ? -1 : 1));
    for (const s of candidates) {
      const events = await this.deps.store.listScenarioEvents(ctx, s.id);
      if (hasOutcome(events.map((e) => e.records))) return { traineeId, completed: true, sessionId: s.id, completedAt: s.endedAt };
    }
    return { traineeId, completed: false, sessionId: undefined, completedAt: undefined };
  }
}
