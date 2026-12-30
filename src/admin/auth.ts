import { createHash, randomBytes } from 'node:crypto';
import type { Clock } from '../simulation/session-service.js';
import type { AccessRepository, Role, TenantContext } from '../store/types.js';

/**
 * Bearer-token authentication for the dashboard API (decision 0006, AC9.5).
 * - Tokens are 32 random bytes, shown once when issued. Only the SHA-256 hash is stored.
 * - The tenant, user and role come from the stored token and user, never from the request.
 * - Expired or revoked tokens, and tokens whose user no longer exists, are rejected.
 */
export const TOKEN_PREFIX = 'cl_';

export interface Principal {
  readonly tenant: TenantContext;
  readonly userId: string;
  readonly role: Role;
  readonly traineeId: string | undefined;
}

export function newToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Parses `Authorization: Bearer <token>`. Anything else is undefined. */
export function bearerToken(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header.trim());
  return m?.[1];
}

export async function authenticate(
  repo: AccessRepository,
  clock: Clock,
  header: string | string[] | undefined,
): Promise<Principal | undefined> {
  const token = bearerToken(header);
  if (token?.startsWith(TOKEN_PREFIX) !== true) return undefined;
  const record = await repo.findTokenByHash(hashToken(token));
  if (!record || record.revokedAt !== undefined) return undefined;
  if (record.expiresAt <= clock.now().toISOString()) return undefined;
  const tenant: TenantContext = { tenantId: record.tenantId };
  const user = await repo.findUser(tenant, record.userId);
  if (!user) return undefined;
  return { tenant, userId: user.id, role: user.role, traineeId: user.traineeId };
}

/** Issues a token for a user and returns the plain token (shown once) and its id. */
export async function issueToken(
  repo: AccessRepository,
  ctx: TenantContext,
  input: { userId: string; tokenId: string; now: Date; days: number },
): Promise<{ token: string; tokenId: string; expiresAt: string }> {
  const user = await repo.findUser(ctx, input.userId);
  if (!user) throw new Error('unknown user');
  const token = newToken();
  const expiresAt = new Date(input.now.getTime() + input.days * 24 * 60 * 60 * 1000).toISOString();
  await repo.createToken(ctx, { id: input.tokenId, userId: user.id, hash: hashToken(token), createdAt: input.now.toISOString(), expiresAt });
  return { token, tokenId: input.tokenId, expiresAt };
}
