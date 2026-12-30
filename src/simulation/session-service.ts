import type { Logger } from 'pino';
import type { SessionRecord, SessionRepository, TenantContext } from '../store/types.js';
import { assertTransition, isTerminal, type SessionStatus } from './lifecycle.js';

export interface Clock {
  now(): Date;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SessionServiceDeps {
  repo: SessionRepository;
  clock: Clock;
  newId: () => string;
  timers: Timers;
  logger: Logger;
  reconnectGraceMs: number;
  /** Scenario assigned to new calls; the call setup menu can change it before the call starts (G6). */
  defaultScenario: { id: string; version: string };
  /** Called once a session reaches a terminal status (for example to score it). Must not throw. */
  onSessionEnded?: (ctx: TenantContext, session: SessionRecord) => void;
}

/**
 * Owns session lifecycle transitions. Every transition is validated against the lifecycle
 * state machine and recorded as an event with reason and correlation ID.
 */
export class SessionService {
  private readonly graceTimers = new Map<string, unknown>();

  constructor(private readonly deps: SessionServiceDeps) {}

  private nowIso(): string {
    return this.deps.clock.now().toISOString();
  }

  /** Called from the voice webhook. Idempotent per (tenant, callSid). */
  async registerCall(ctx: TenantContext, callSid: string, opts: { traineeId?: string } = {}): Promise<SessionRecord> {
    const now = this.nowIso();
    const { session, created } = await this.deps.repo.getOrCreateByCallSid(ctx, {
      callSid,
      newId: this.deps.newId(),
      correlationId: this.deps.newId(),
      scenarioId: this.deps.defaultScenario.id,
      scenarioVersion: this.deps.defaultScenario.version,
      now,
      ...(opts.traineeId === undefined ? {} : { traineeId: opts.traineeId }),
    });
    await this.deps.repo.appendEvent(ctx, {
      sessionId: session.id,
      type: created ? 'session.created' : 'webhook.duplicate',
      from: undefined,
      to: created ? 'CREATED' : undefined,
      reason: created ? 'voice_webhook' : 'duplicate_voice_webhook',
      correlationId: session.correlationId,
      at: now,
    });
    return session;
  }

  /**
   * G6/G13: records the scenario and trainee chosen during call setup (PIN and menu). Only
   * while the session is CREATED; returns undefined if the simulation has already started.
   * The event names ids and the method only, never digits the caller pressed.
   */
  async applySetup(
    ctx: TenantContext,
    sessionId: string,
    setup: { scenarioId: string; scenarioVersion: string; traineeId: string | undefined; reason: string },
  ): Promise<SessionRecord | undefined> {
    const updated = await this.deps.repo.updateSessionSetup(ctx, sessionId, setup);
    if (!updated) return undefined;
    await this.deps.repo.appendEvent(ctx, {
      sessionId,
      type: 'session.setup',
      from: 'CREATED',
      to: 'CREATED',
      reason: `${setup.reason}:${setup.scenarioId}@${setup.scenarioVersion}`,
      correlationId: updated.correlationId,
      at: this.nowIso(),
    });
    return updated;
  }

  /**
   * Called on a Conversation Relay `setup` message. Returns undefined if the session is already
   * terminal (the connection must then be closed).
   */
  async attachConnection(
    ctx: TenantContext,
    input: { callSid: string; relaySessionId: string; reconnect: boolean },
  ): Promise<
    { session: SessionRecord; resumed: boolean; duplicate: boolean; handoffConnected?: boolean } | undefined
  > {
    let session = await this.deps.repo.findByCallSid(ctx, input.callSid);
    if (!session) {
      // Setup without a prior webhook should not happen; record it rather than guess.
      session = await this.registerCall(ctx, input.callSid);
    }
    if (isTerminal(session.status)) return undefined;

    this.cancelGrace(session.id);
    session.relaySessionId = input.relaySessionId;
    session.connectionCount += 1;

    if (session.status === 'CREATED') {
      await this.transition(ctx, session, 'ACTIVE', 'relay_setup');
      return { session, resumed: false, duplicate: false };
    }
    if (session.status === 'DISCONNECTED') {
      await this.transition(ctx, session, 'ACTIVE', input.reconnect ? 'relay_reconnect' : 'relay_new_connection');
      return { session, resumed: true, duplicate: false };
    }
    if (session.status === 'HANDOFF_PENDING') {
      // The next character's Relay session connected after a handoff.
      await this.transition(ctx, session, 'ACTIVE', 'handoff_connected');
      return { session, resumed: true, duplicate: false, handoffConnected: true };
    }
    // Already active (duplicate setup, or a reconnect that arrived before the close event).
    session.updatedAt = this.nowIso();
    await this.deps.repo.save(ctx, session);
    await this.deps.repo.appendEvent(ctx, {
      sessionId: session.id,
      type: input.reconnect ? 'relay.reconnect' : 'relay.setup_duplicate',
      from: session.status,
      to: session.status,
      reason: input.reconnect ? 'relay_reconnect' : 'duplicate_setup',
      correlationId: session.correlationId,
      at: session.updatedAt,
    });
    return { session, resumed: input.reconnect, duplicate: !input.reconnect };
  }

  /**
   * Called when the WebSocket closes. With reconnect enabled the session waits
   * `reconnectGraceMs` for a new connection before it ends.
   */
  async connectionClosed(
    ctx: TenantContext,
    sessionId: string,
    opts: { reconnectExpected: boolean; reason: string },
  ): Promise<void> {
    const session = await this.deps.repo.findById(ctx, sessionId);
    if (!session || isTerminal(session.status)) return;
    // During a handoff the old socket closing is expected; the handoff controller owns the outcome.
    if (session.status === 'HANDOFF_PENDING') return;
    if (!opts.reconnectExpected || this.deps.reconnectGraceMs === 0) {
      await this.transition(ctx, session, 'ENDED', opts.reason);
      return;
    }
    if (session.status !== 'DISCONNECTED') {
      await this.transition(ctx, session, 'DISCONNECTED', opts.reason);
    }
    this.cancelGrace(sessionId);
    const correlationId = session.correlationId;
    const handle = this.deps.timers.setTimeout(() => {
      this.graceTimers.delete(sessionId);
      void this.endIfStillDisconnected(ctx, sessionId).catch((err: unknown) => {
        this.deps.logger.error({ err, correlationId, sessionId }, 'failed to end session after reconnect grace');
      });
    }, this.deps.reconnectGraceMs);
    this.graceTimers.set(sessionId, handle);
  }

  async end(ctx: TenantContext, sessionId: string, reason: string): Promise<void> {
    const session = await this.deps.repo.findById(ctx, sessionId);
    if (!session || isTerminal(session.status)) return;
    this.cancelGrace(sessionId);
    await this.transition(ctx, session, 'ENDED', reason);
  }

  findByCallSid(ctx: TenantContext, callSid: string): Promise<SessionRecord | undefined> {
    return this.deps.repo.findByCallSid(ctx, callSid);
  }

  findById(ctx: TenantContext, id: string): Promise<SessionRecord | undefined> {
    return this.deps.repo.findById(ctx, id);
  }

  /** ACTIVE -> HANDOFF_PENDING. Returns false if the session cannot start a handoff. */
  async beginHandoff(ctx: TenantContext, sessionId: string, handoffId: string): Promise<boolean> {
    const session = await this.deps.repo.findById(ctx, sessionId);
    if (session?.status !== 'ACTIVE') return false;
    await this.transition(ctx, session, 'HANDOFF_PENDING', `handoff:${handoffId}`);
    return true;
  }

  /** Ends the session because the trainee asked to stop, or a safety check fired. */
  async stop(
    ctx: TenantContext,
    sessionId: string,
    status: 'STOPPED_BY_TRAINEE' | 'SAFETY_STOPPED',
    reason: string,
  ): Promise<void> {
    const session = await this.deps.repo.findById(ctx, sessionId);
    if (!session || isTerminal(session.status)) return;
    this.cancelGrace(sessionId);
    await this.transition(ctx, session, status, reason);
  }

  private async endIfStillDisconnected(ctx: TenantContext, sessionId: string): Promise<void> {
    const session = await this.deps.repo.findById(ctx, sessionId);
    if (session?.status === 'DISCONNECTED') {
      await this.transition(ctx, session, 'ENDED', 'reconnect_timeout');
    }
  }

  private cancelGrace(sessionId: string): void {
    const handle = this.graceTimers.get(sessionId);
    if (handle !== undefined) {
      this.deps.timers.clearTimeout(handle);
      this.graceTimers.delete(sessionId);
    }
  }

  private async transition(
    ctx: TenantContext,
    session: SessionRecord,
    to: SessionStatus,
    reason: string,
  ): Promise<void> {
    const from = session.status;
    assertTransition(from, to);
    const at = this.nowIso();
    session.status = to;
    session.updatedAt = at;
    if (to === 'ENDED' || to === 'STOPPED_BY_TRAINEE' || to === 'SAFETY_STOPPED') {
      session.endedAt = at;
      session.endReason = reason;
    }
    await this.deps.repo.save(ctx, session);
    await this.deps.repo.appendEvent(ctx, {
      sessionId: session.id,
      type: 'session.transition',
      from,
      to,
      reason,
      correlationId: session.correlationId,
      at,
    });
    this.deps.logger.info(
      { correlationId: session.correlationId, sessionId: session.id, from, to, reason },
      'session transition',
    );
    if (isTerminal(to) && this.deps.onSessionEnded) {
      try {
        this.deps.onSessionEnded(ctx, { ...session });
      } catch (err) {
        this.deps.logger.error({ err, correlationId: session.correlationId, sessionId: session.id }, 'session end hook failed');
      }
    }
  }
}
