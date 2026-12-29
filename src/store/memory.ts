import type { LifecycleEvent, SessionRecord, SessionRepository, TenantContext } from './types.js';

/**
 * In-memory SessionRepository. Used for Phase 1 and tests. Data is lost on restart.
 * Every read and write is keyed by tenant, so a wrong tenant sees nothing.
 * Phase 2 (task P2.7) adds the SQLite implementation behind the same interface.
 */
export class InMemorySessionRepository implements SessionRepository {
  private readonly sessions = new Map<string, SessionRecord>(); // key: tenant|id
  private readonly byCallSid = new Map<string, string>(); // key: tenant|callSid -> id
  private readonly events = new Map<string, LifecycleEvent[]>(); // key: tenant|sessionId
  private available = true;

  /** Test hook: simulate the store going down. */
  setAvailable(available: boolean): void {
    this.available = available;
  }

  private check(): void {
    if (!this.available) throw new Error('session store unavailable');
  }

  getOrCreateByCallSid(
    ctx: TenantContext,
    input: { callSid: string; newId: string; correlationId: string; now: string },
  ): Promise<{ session: SessionRecord; created: boolean }> {
    this.check();
    const callKey = `${ctx.tenantId}|${input.callSid}`;
    const existingId = this.byCallSid.get(callKey);
    if (existingId !== undefined) {
      const existing = this.sessions.get(`${ctx.tenantId}|${existingId}`);
      if (existing) return Promise.resolve({ session: { ...existing }, created: false });
    }
    const session: SessionRecord = {
      id: input.newId,
      tenantId: ctx.tenantId,
      callSid: input.callSid,
      correlationId: input.correlationId,
      status: 'CREATED',
      relaySessionId: undefined,
      connectionCount: 0,
      createdAt: input.now,
      updatedAt: input.now,
      endedAt: undefined,
      endReason: undefined,
    };
    this.sessions.set(`${ctx.tenantId}|${session.id}`, session);
    this.byCallSid.set(callKey, session.id);
    return Promise.resolve({ session: { ...session }, created: true });
  }

  findByCallSid(ctx: TenantContext, callSid: string): Promise<SessionRecord | undefined> {
    this.check();
    const id = this.byCallSid.get(`${ctx.tenantId}|${callSid}`);
    const s = id === undefined ? undefined : this.sessions.get(`${ctx.tenantId}|${id}`);
    return Promise.resolve(s ? { ...s } : undefined);
  }

  findById(ctx: TenantContext, id: string): Promise<SessionRecord | undefined> {
    this.check();
    const s = this.sessions.get(`${ctx.tenantId}|${id}`);
    return Promise.resolve(s ? { ...s } : undefined);
  }

  save(ctx: TenantContext, session: SessionRecord): Promise<void> {
    this.check();
    if (session.tenantId !== ctx.tenantId) {
      return Promise.reject(new Error('tenant mismatch on save'));
    }
    const key = `${ctx.tenantId}|${session.id}`;
    if (!this.sessions.has(key)) return Promise.reject(new Error('unknown session'));
    this.sessions.set(key, { ...session });
    return Promise.resolve();
  }

  appendEvent(
    ctx: TenantContext,
    event: Omit<LifecycleEvent, 'seq' | 'tenantId'>,
  ): Promise<LifecycleEvent> {
    this.check();
    const key = `${ctx.tenantId}|${event.sessionId}`;
    const list = this.events.get(key) ?? [];
    const stored: LifecycleEvent = { ...event, tenantId: ctx.tenantId, seq: list.length + 1 };
    list.push(stored);
    this.events.set(key, list);
    return Promise.resolve(stored);
  }

  listEvents(ctx: TenantContext, sessionId: string): Promise<LifecycleEvent[]> {
    this.check();
    return Promise.resolve([...(this.events.get(`${ctx.tenantId}|${sessionId}`) ?? [])]);
  }

  ping(): Promise<void> {
    return this.available ? Promise.resolve() : Promise.reject(new Error('session store unavailable'));
  }
}
