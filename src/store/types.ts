import type { SessionStatus } from '../simulation/lifecycle.js';

/**
 * Tenant context is created server-side (from configuration or, later, the authenticated
 * principal). It is never built from client-supplied input.
 */
export interface TenantContext {
  readonly tenantId: string;
}

export interface SessionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly callSid: string;
  readonly correlationId: string;
  status: SessionStatus;
  relaySessionId: string | undefined;
  connectionCount: number;
  readonly createdAt: string;
  updatedAt: string;
  endedAt: string | undefined;
  endReason: string | undefined;
}

export interface LifecycleEvent {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly seq: number;
  readonly type: string;
  readonly from: SessionStatus | undefined;
  readonly to: SessionStatus | undefined;
  readonly reason: string;
  readonly correlationId: string;
  readonly at: string;
}

export interface SessionRepository {
  /** Returns the existing session for (tenant, callSid) or creates it. Idempotent. */
  getOrCreateByCallSid(
    ctx: TenantContext,
    input: { callSid: string; newId: string; correlationId: string; now: string },
  ): Promise<{ session: SessionRecord; created: boolean }>;
  findByCallSid(ctx: TenantContext, callSid: string): Promise<SessionRecord | undefined>;
  findById(ctx: TenantContext, id: string): Promise<SessionRecord | undefined>;
  save(ctx: TenantContext, session: SessionRecord): Promise<void>;
  appendEvent(ctx: TenantContext, event: Omit<LifecycleEvent, 'seq' | 'tenantId'>): Promise<LifecycleEvent>;
  listEvents(ctx: TenantContext, sessionId: string): Promise<LifecycleEvent[]>;
  /** Readiness probe. Throws if the store is unavailable. */
  ping(): Promise<void>;
}
