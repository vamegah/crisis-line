import type { AccessRepository, Role, SessionRecord } from '../store/types.js';
import type { Principal } from './auth.js';

/**
 * Role-based access control (AC9.4). Two layers, both server-side:
 * 1. Permission by role, checked before the handler runs.
 * 2. Visibility of a session's data by trainee: own trainee for Trainee, cohort trainees for
 *    Trainer, everything in the tenant for Tenant Admin. Scenario Authors see no session data.
 */
export type Permission =
  | 'sessions.read'
  | 'scores.rescore'
  | 'reports.trainee'
  | 'reports.cohort'
  | 'scenarios.list'
  | 'scenarios.read'
  | 'scenarios.validate'
  | 'trainees.delete'
  | 'audit.read'
  | 'metrics.read'
  /** G6. Trainers only for cohorts they belong to; checked again in AssignmentService. */
  | 'assignments.create'
  /** G6. Trainees see their own progress only. */
  | 'assignments.read'
  /** G10. Own tenant's settings and numbers, read-only. */
  | 'tenant.read'
  /** G11. Scenario drafts of the tenant. */
  | 'drafts.read'
  | 'drafts.write';

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  trainee: ['sessions.read', 'reports.trainee', 'assignments.read'],
  trainer: ['sessions.read', 'scores.rescore', 'reports.trainee', 'reports.cohort', 'scenarios.list', 'assignments.create', 'assignments.read'],
  scenario_author: ['scenarios.list', 'scenarios.read', 'scenarios.validate', 'drafts.read', 'drafts.write'],
  tenant_admin: [
    'drafts.read',
    'drafts.write',
    'tenant.read',
    'assignments.create',
    'assignments.read',
    'sessions.read',
    'scores.rescore',
    'reports.trainee',
    'reports.cohort',
    'scenarios.list',
    'scenarios.read',
    'scenarios.validate',
    'trainees.delete',
    'audit.read',
    'metrics.read',
  ],
};

export function can(principal: Principal, permission: Permission): boolean {
  return ROLE_PERMISSIONS[principal.role].includes(permission);
}

/** Which trainees' data a principal may see. `all` only for Tenant Admin. */
export type TraineeScope = { kind: 'all' } | { kind: 'some'; traineeIds: ReadonlySet<string> };

export async function traineeScope(repo: AccessRepository, p: Principal): Promise<TraineeScope> {
  switch (p.role) {
    case 'tenant_admin':
      return { kind: 'all' };
    case 'trainer':
      return { kind: 'some', traineeIds: new Set(await repo.traineeIdsForTrainer(p.tenant, p.userId)) };
    case 'trainee':
      return { kind: 'some', traineeIds: new Set(p.traineeId === undefined ? [] : [p.traineeId]) };
    case 'scenario_author':
      return { kind: 'some', traineeIds: new Set() };
  }
}

export function inScope(scope: TraineeScope, traineeId: string | undefined): boolean {
  if (scope.kind === 'all') return true;
  // Sessions not linked to a trainee are visible to Tenant Admins only.
  return traineeId !== undefined && scope.traineeIds.has(traineeId);
}

export function sessionVisible(scope: TraineeScope, session: SessionRecord): boolean {
  return inScope(scope, session.traineeId);
}
