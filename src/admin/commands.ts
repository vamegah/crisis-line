import { randomBytes } from 'node:crypto';
import { issuePin } from '../privacy/pin.js';
import { callerKey } from '../privacy/trainee-key.js';
import { ROLES, type Role, type Store, type TenantContext } from '../store/types.js';
import { issueToken } from './auth.js';

/**
 * Admin operations used by the command-line tool (decision 0006: user, token and cohort
 * management is CLI-only in CORE). Each writes an audit entry with ids only.
 */
export interface AdminContext {
  store: Store;
  tenant: TenantContext;
  now: () => Date;
  newId: () => string;
}

const audit = (a: AdminContext, action: string, target: string, details: Record<string, unknown> = {}) =>
  a.store.appendAudit(a.tenant, { actor: 'cli', action, target, details: JSON.stringify(details), correlationId: undefined, at: a.now().toISOString() });

export function parseRole(value: string): Role {
  const role = ROLES.find((r) => r === value);
  if (!role) throw new Error(`role must be one of: ${ROLES.join(', ')}`);
  return role;
}

export async function createUser(a: AdminContext, input: { role: Role; label: string; days: number }) {
  if (input.label.trim().length === 0 || input.label.length > 80) throw new Error('label must be 1 to 80 characters');
  const user = await a.store.createUser(a.tenant, {
    id: `user-${a.newId()}`,
    role: input.role,
    label: input.label.trim(),
    traineeId: undefined,
    createdAt: a.now().toISOString(),
  });
  const token = await issueToken(a.store, a.tenant, { userId: user.id, tokenId: `tok-${a.newId()}`, now: a.now(), days: input.days });
  await audit(a, 'user.created', `user:${user.id}`, { role: user.role, tokenId: token.tokenId });
  return { user, ...token };
}

export async function newUserToken(a: AdminContext, input: { userId: string; days: number }) {
  const token = await issueToken(a.store, a.tenant, { userId: input.userId, tokenId: `tok-${a.newId()}`, now: a.now(), days: input.days });
  await audit(a, 'token.issued', `user:${input.userId}`, { tokenId: token.tokenId });
  return token;
}

export async function revokeToken(a: AdminContext, tokenId: string): Promise<boolean> {
  const ok = await a.store.revokeToken(a.tenant, tokenId, a.now().toISOString());
  if (ok) await audit(a, 'token.revoked', `token:${tokenId}`);
  return ok;
}

/**
 * Links a trainee user to the trainee record of a phone number, using the same pseudonymous
 * key as calls. The number is used once and never stored.
 */
export async function linkTrainee(a: AdminContext, input: { userId: string; phone: string; secret: string | undefined }) {
  if (input.secret === undefined) throw new Error('TRAINEE_KEY_SECRET is not set');
  const user = await a.store.findUser(a.tenant, input.userId);
  if (user?.role !== 'trainee') throw new Error('user must exist and have the trainee role');
  const key = callerKey(input.secret, input.phone);
  if (key === undefined) throw new Error('phone must be in E.164 format, for example +15555550100');
  const trainee = await a.store.getOrCreateTrainee(a.tenant, { callerKey: key, newId: `trainee-${a.newId()}`, now: a.now().toISOString() });
  await a.store.setUserTrainee(a.tenant, user.id, trainee.id);
  await audit(a, 'user.linked_trainee', `user:${user.id}`, { traineeId: trainee.id });
  return { userId: user.id, traineeId: trainee.id };
}

/**
 * G13: creates or replaces a trainee's phone PIN and returns the 8 digits once. Target is a
 * trainee id, or a trainee user. A trainee user not yet linked to a phone gets a new trainee
 * record whose caller key is random, so it can never match a phone number.
 */
export async function setPin(a: AdminContext, input: { traineeId: string } | { traineeUserId: string }) {
  let traineeId: string;
  if ('traineeId' in input) {
    if (!(await a.store.findTrainee(a.tenant, input.traineeId))) throw new Error('unknown trainee');
    traineeId = input.traineeId;
  } else {
    const user = await a.store.findUser(a.tenant, input.traineeUserId);
    if (user?.role !== 'trainee') throw new Error('user must exist and have the trainee role');
    if (user.traineeId !== undefined) traineeId = user.traineeId;
    else {
      const trainee = await a.store.getOrCreateTrainee(a.tenant, {
        callerKey: `nophone-${randomBytes(16).toString('hex')}`,
        newId: `trainee-${a.newId()}`,
        now: a.now().toISOString(),
      });
      await a.store.setUserTrainee(a.tenant, user.id, trainee.id);
      await audit(a, 'user.linked_trainee', `user:${user.id}`, { traineeId: trainee.id, method: 'pin' });
      traineeId = trainee.id;
    }
  }
  const pin = await issuePin(a.store, a.tenant, traineeId, a.now());
  await audit(a, 'pin.set', `trainee:${traineeId}`);
  return { traineeId, pin };
}

export async function clearPin(a: AdminContext, traineeId: string): Promise<boolean> {
  const ok = await a.store.deleteTraineePin(a.tenant, traineeId);
  if (ok) await audit(a, 'pin.cleared', `trainee:${traineeId}`);
  return ok;
}

export async function createCohort(a: AdminContext, name: string) {
  if (name.trim().length === 0 || name.length > 80) throw new Error('name must be 1 to 80 characters');
  const cohort = { id: `cohort-${a.newId()}`, name: name.trim(), createdAt: a.now().toISOString() };
  await a.store.createCohort(a.tenant, cohort);
  await audit(a, 'cohort.created', `cohort:${cohort.id}`);
  return cohort;
}

/** Adds a trainer (by user id) or a trainee (by trainee user id or trainee id) to a cohort. */
export async function addToCohort(
  a: AdminContext,
  input: { cohortId: string } & ({ trainerUserId: string } | { traineeUserId: string } | { traineeId: string }),
) {
  let member: { kind: 'trainer' | 'trainee'; memberId: string };
  if ('trainerUserId' in input) {
    const u = await a.store.findUser(a.tenant, input.trainerUserId);
    if (u?.role !== 'trainer') throw new Error('user must exist and have the trainer role');
    member = { kind: 'trainer', memberId: u.id };
  } else if ('traineeUserId' in input) {
    const u = await a.store.findUser(a.tenant, input.traineeUserId);
    if (u?.traineeId === undefined) throw new Error('user must exist and be linked to a trainee');
    member = { kind: 'trainee', memberId: u.traineeId };
  } else {
    if (!(await a.store.findTrainee(a.tenant, input.traineeId))) throw new Error('unknown trainee');
    member = { kind: 'trainee', memberId: input.traineeId };
  }
  await a.store.addCohortMember(a.tenant, { cohortId: input.cohortId, ...member });
  await audit(a, 'cohort.member_added', `cohort:${input.cohortId}`, member);
  return member;
}
