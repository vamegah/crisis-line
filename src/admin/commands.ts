import { randomBytes } from 'node:crypto';
import { issuePin } from '../privacy/pin.js';
import { callerKey } from '../privacy/trainee-key.js';
import { ROLES, type Role, type Store, type TenantContext, type TenantRecord, type TenantSettings } from '../store/types.js';
import { E164, parseTenantSettings, TENANT_ID_PATTERN } from '../tenancy/settings.js';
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

/** Audit entries never hold a full phone number, even an organization's own (decision 0011). */
export const maskNumber = (n: string) => `${'*'.repeat(Math.max(0, n.length - 4))}${n.slice(-4)}`;

/** G10: creates the tenant `a.tenant` with a display name and no settings (all from env). */
export async function createTenant(a: AdminContext, name: string) {
  if (!TENANT_ID_PATTERN.test(a.tenant.tenantId)) throw new Error('tenant id must be lowercase letters, digits and dashes, 1 to 63 characters');
  if (name.trim().length === 0 || name.length > 80) throw new Error('name must be 1 to 80 characters');
  const now = a.now().toISOString();
  const tenant: TenantRecord = { id: a.tenant.tenantId, name: name.trim(), settings: {}, createdAt: now, updatedAt: now };
  await a.store.createTenant(tenant);
  await audit(a, 'tenant.created', `tenant:${tenant.id}`);
  return tenant;
}

export const TENANT_SETTING_KEYS = [
  'transcriptRetentionDays',
  'auditRetentionDays',
  'scoreRetentionDays',
  'maxConcurrentCalls',
  'maxConcurrentCallsPerCaller',
  'autoEnrollCohortId',
  'scenarioMenu',
] as const satisfies readonly (keyof TenantSettings)[];
export type TenantSettingKey = (typeof TENANT_SETTING_KEYS)[number];

/**
 * G10: changes settings of `a.tenant`. `set` values replace, `clear` keys return to the env
 * default. `checkMenu` returns problems with menu entries (for example not published).
 */
export async function setTenantSettings(
  a: AdminContext,
  input: { set: TenantSettings; clear: readonly TenantSettingKey[]; checkMenu: (keys: readonly string[]) => string[] },
) {
  const current = await a.store.getTenant(a.tenant.tenantId);
  if (!current) throw new Error('unknown tenant; create it first with create-tenant');
  const cleared = new Set<string>(input.clear);
  const merged = Object.fromEntries(Object.entries({ ...current.settings, ...input.set }).filter(([k]) => !cleared.has(k)));
  const settings = parseTenantSettings(merged);
  if (settings.scenarioMenu !== undefined) {
    const problems = input.checkMenu(settings.scenarioMenu);
    if (problems.length > 0) throw new Error(problems.join('; '));
  }
  if (settings.autoEnrollCohortId !== undefined && !(await a.store.listCohorts(a.tenant)).some((c) => c.id === settings.autoEnrollCohortId)) {
    throw new Error('autoEnrollCohortId must be a cohort of this tenant');
  }
  await a.store.updateTenantSettings(a.tenant.tenantId, settings, a.now().toISOString());
  await audit(a, 'tenant.settings_changed', `tenant:${a.tenant.tenantId}`, { set: Object.keys(input.set), clear: input.clear });
  return { tenantId: a.tenant.tenantId, settings };
}

/** G10: points a dialed number at `a.tenant` (the default tenant needs no row). */
export async function mapNumber(a: AdminContext, input: { number: string; defaultTenantId: string }) {
  if (!E164.test(input.number)) throw new Error('number must be in E.164 format, for example +15555550100');
  if (a.tenant.tenantId !== input.defaultTenantId && !(await a.store.getTenant(a.tenant.tenantId))) {
    throw new Error('unknown tenant; create it first with create-tenant');
  }
  const previous = await a.store.findTenantForNumber(input.number);
  await a.store.mapNumber({ number: input.number, tenantId: a.tenant.tenantId, createdAt: a.now().toISOString() });
  await audit(a, 'number.mapped', `tenant:${a.tenant.tenantId}`, { number: maskNumber(input.number), previousTenant: previous });
  return { number: input.number, tenantId: a.tenant.tenantId };
}

export async function unmapNumber(a: AdminContext, number: string): Promise<boolean> {
  const owner = await a.store.findTenantForNumber(number);
  if (owner !== a.tenant.tenantId) return false;
  const ok = await a.store.unmapNumber(number);
  if (ok) await audit(a, 'number.unmapped', `tenant:${a.tenant.tenantId}`, { number: maskNumber(number) });
  return ok;
}

export async function listTenants(a: Pick<AdminContext, 'store'>) {
  const out = [];
  for (const t of await a.store.listTenants()) {
    out.push({ ...t, numbers: (await a.store.listNumbers({ tenantId: t.id })).map((n) => n.number) });
  }
  return out;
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
