import {
  SequenceConflictError,
  type LifecycleEvent,
  type NewSessionInput,
  type SessionRecord,
  type Store,
  type StoredScenarioEvent,
  type TenantContext,
} from './types.js';

/**
 * In-memory store for tests. Data is lost on restart. Every read and write is keyed by tenant,
 * so a wrong tenant sees nothing. Production uses SqliteStore behind the same interfaces.
 */
export class InMemorySessionRepository implements Store {
  private readonly sessions = new Map<string, SessionRecord>(); // key: tenant|id
  private readonly byCallSid = new Map<string, string>(); // key: tenant|callSid -> id
  private readonly events = new Map<string, LifecycleEvent[]>(); // key: tenant|sessionId
  private readonly scenarioEvents = new Map<string, StoredScenarioEvent[]>(); // key: tenant|sessionId
  private available = true;

  /** Test hook: simulate the store going down. */
  setAvailable(available: boolean): void {
    this.available = available;
  }

  private check(): void {
    if (!this.available) throw new Error('session store unavailable');
  }

  getOrCreateByCallSid(ctx: TenantContext, input: NewSessionInput): Promise<{ session: SessionRecord; created: boolean }> {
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
      scenarioId: input.scenarioId,
      scenarioVersion: input.scenarioVersion,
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
    if (session.tenantId !== ctx.tenantId) return Promise.reject(new Error('tenant mismatch on save'));
    const key = `${ctx.tenantId}|${session.id}`;
    if (!this.sessions.has(key)) return Promise.reject(new Error('unknown session'));
    this.sessions.set(key, { ...session });
    return Promise.resolve();
  }

  appendEvent(ctx: TenantContext, event: Omit<LifecycleEvent, 'seq' | 'tenantId'>): Promise<LifecycleEvent> {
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

  appendScenarioEvent(ctx: TenantContext, event: StoredScenarioEvent): Promise<void> {
    this.check();
    const key = `${ctx.tenantId}|${event.sessionId}`;
    const list = this.scenarioEvents.get(key) ?? [];
    if (list.some((e) => e.seq === event.seq)) return Promise.reject(new SequenceConflictError(event.sessionId, event.seq));
    list.push({ ...event });
    this.scenarioEvents.set(key, list);
    return Promise.resolve();
  }

  listScenarioEvents(ctx: TenantContext, sessionId: string): Promise<StoredScenarioEvent[]> {
    this.check();
    const list = this.scenarioEvents.get(`${ctx.tenantId}|${sessionId}`) ?? [];
    return Promise.resolve([...list].sort((a, b) => a.seq - b.seq).map((e) => ({ ...e })));
  }

  /** Test hook: overwrite a stored scenario event to simulate tampering. */
  tamperScenarioEvent(ctx: TenantContext, sessionId: string, seq: number, patch: Partial<StoredScenarioEvent>): void {
    const list = this.scenarioEvents.get(`${ctx.tenantId}|${sessionId}`) ?? [];
    const i = list.findIndex((e) => e.seq === seq);
    const current = list[i];
    if (current) list[i] = { ...current, ...patch };
  }

  ping(): Promise<void> {
    return this.available ? Promise.resolve() : Promise.reject(new Error('session store unavailable'));
  }
}
