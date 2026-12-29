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
  /** Scenario id and version are fixed when the session is created (AC3.2). */
  readonly scenarioId: string;
  readonly scenarioVersion: string;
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

export interface NewSessionInput {
  callSid: string;
  newId: string;
  correlationId: string;
  scenarioId: string;
  scenarioVersion: string;
  now: string;
}

export interface SessionRepository {
  /** Returns the existing session for (tenant, callSid) or creates it. Idempotent. */
  getOrCreateByCallSid(ctx: TenantContext, input: NewSessionInput): Promise<{ session: SessionRecord; created: boolean }>;
  findByCallSid(ctx: TenantContext, callSid: string): Promise<SessionRecord | undefined>;
  findById(ctx: TenantContext, id: string): Promise<SessionRecord | undefined>;
  save(ctx: TenantContext, session: SessionRecord): Promise<void>;
  appendEvent(ctx: TenantContext, event: Omit<LifecycleEvent, 'seq' | 'tenantId'>): Promise<LifecycleEvent>;
  listEvents(ctx: TenantContext, sessionId: string): Promise<LifecycleEvent[]>;
  /** Readiness probe. Throws if the store is unavailable. */
  ping(): Promise<void>;
}

/**
 * One stored scenario engine input, with the records the engine derived and the state hash
 * after applying it. Stored rows are append-only by application convention.
 */
export interface StoredScenarioEvent {
  readonly sessionId: string;
  readonly seq: number;
  readonly type: string;
  /** JSON of the event body (never caller speech). */
  readonly payload: string;
  /** JSON array of engine records. */
  readonly records: string;
  readonly stateHash: string;
  readonly correlationId: string;
  readonly at: string;
}

export class SequenceConflictError extends Error {
  constructor(sessionId: string, seq: number) {
    super(`scenario event seq ${String(seq)} already exists for session ${sessionId}`);
    this.name = 'SequenceConflictError';
  }
}

export interface ScenarioEventRepository {
  /** Throws SequenceConflictError if (session, seq) already exists. */
  appendScenarioEvent(ctx: TenantContext, event: StoredScenarioEvent): Promise<void>;
  listScenarioEvents(ctx: TenantContext, sessionId: string): Promise<StoredScenarioEvent[]>;
}

export type Store = SessionRepository & ScenarioEventRepository;
