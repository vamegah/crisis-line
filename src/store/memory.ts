import {
  SequenceConflictError,
  type AuditEntry,
  type ConsentRecord,
  type LifecycleEvent,
  type NewSessionInput,
  type PurgeCounts,
  type PurgeCutoffs,
  type ScoreRecord,
  type SessionRecord,
  type SessionSummary,
  type Store,
  type StoredScenarioEvent,
  type TenantContext,
  type TraineeDeletionCounts,
  type TraineeRecord,
  type TranscriptTurn,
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
  private readonly trainees = new Map<string, TraineeRecord>(); // key: tenant|id
  private readonly consents = new Map<string, ConsentRecord[]>(); // key: tenant|sessionId
  private readonly transcripts = new Map<string, TranscriptTurn[]>(); // key: tenant|sessionId
  private readonly summaries = new Map<string, SessionSummary>(); // key: tenant|sessionId
  private readonly audit = new Map<string, AuditEntry[]>(); // key: tenant
  private readonly auditSeq = new Map<string, number>(); // key: tenant
  private readonly scores: { tenant: string; record: ScoreRecord }[] = []; // insertion order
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
      traineeId: input.traineeId,
      consentStatus: 'pending',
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
    const current = this.sessions.get(key);
    if (!current) return Promise.reject(new Error('unknown session'));
    // The trainee link is fixed at creation.
    this.sessions.set(key, { ...session, traineeId: current.traineeId });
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

  getOrCreateTrainee(ctx: TenantContext, input: { callerKey: string; newId: string; now: string }): Promise<TraineeRecord> {
    this.check();
    for (const t of this.trainees.values()) {
      if (t.tenantId === ctx.tenantId && t.callerKey === input.callerKey) return Promise.resolve({ ...t });
    }
    const t: TraineeRecord = { id: input.newId, tenantId: ctx.tenantId, callerKey: input.callerKey, createdAt: input.now };
    this.trainees.set(`${ctx.tenantId}|${t.id}`, t);
    return Promise.resolve({ ...t });
  }

  findTrainee(ctx: TenantContext, id: string): Promise<TraineeRecord | undefined> {
    this.check();
    const t = this.trainees.get(`${ctx.tenantId}|${id}`);
    return Promise.resolve(t ? { ...t } : undefined);
  }

  listSessionsByTrainee(ctx: TenantContext, traineeId: string): Promise<SessionRecord[]> {
    this.check();
    const out = [...this.sessions.values()].filter((s) => s.tenantId === ctx.tenantId && s.traineeId === traineeId);
    return Promise.resolve(out.map((s) => ({ ...s })).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)));
  }

  recordConsent(ctx: TenantContext, consent: ConsentRecord): Promise<void> {
    this.check();
    const key = `${ctx.tenantId}|${consent.sessionId}`;
    this.consents.set(key, [...(this.consents.get(key) ?? []), { ...consent }]);
    return Promise.resolve();
  }

  listConsents(ctx: TenantContext, sessionId: string): Promise<ConsentRecord[]> {
    this.check();
    return Promise.resolve((this.consents.get(`${ctx.tenantId}|${sessionId}`) ?? []).map((c) => ({ ...c })));
  }

  appendTranscript(ctx: TenantContext, turn: TranscriptTurn): Promise<void> {
    this.check();
    const key = `${ctx.tenantId}|${turn.sessionId}`;
    this.transcripts.set(key, [...(this.transcripts.get(key) ?? []), { ...turn }]);
    return Promise.resolve();
  }

  listTranscript(ctx: TenantContext, sessionId: string): Promise<TranscriptTurn[]> {
    this.check();
    return Promise.resolve((this.transcripts.get(`${ctx.tenantId}|${sessionId}`) ?? []).map((t) => ({ ...t })));
  }

  saveSummary(ctx: TenantContext, summary: SessionSummary): Promise<void> {
    this.check();
    this.summaries.set(`${ctx.tenantId}|${summary.sessionId}`, { ...summary });
    return Promise.resolve();
  }

  getSummary(ctx: TenantContext, sessionId: string): Promise<SessionSummary | undefined> {
    this.check();
    const s = this.summaries.get(`${ctx.tenantId}|${sessionId}`);
    return Promise.resolve(s ? { ...s } : undefined);
  }

  appendAudit(ctx: TenantContext, entry: Omit<AuditEntry, 'seq'>): Promise<AuditEntry> {
    this.check();
    const seq = (this.auditSeq.get(ctx.tenantId) ?? 0) + 1;
    this.auditSeq.set(ctx.tenantId, seq);
    const stored: AuditEntry = { ...entry, seq };
    this.audit.set(ctx.tenantId, [...(this.audit.get(ctx.tenantId) ?? []), stored]);
    return Promise.resolve({ ...stored });
  }

  listAudit(ctx: TenantContext): Promise<AuditEntry[]> {
    this.check();
    return Promise.resolve((this.audit.get(ctx.tenantId) ?? []).map((a) => ({ ...a })));
  }

  purgeExpired(ctx: TenantContext, cutoffs: PurgeCutoffs): Promise<PurgeCounts> {
    this.check();
    const prefix = `${ctx.tenantId}|`;
    let transcriptTurns = 0;
    for (const [key, list] of this.transcripts) {
      if (!key.startsWith(prefix)) continue;
      const kept = list.filter((t) => t.at >= cutoffs.transcriptsBefore);
      transcriptTurns += list.length - kept.length;
      this.transcripts.set(key, kept);
    }
    let summaries = 0;
    for (const [key, s] of this.summaries) {
      if (key.startsWith(prefix) && s.at < cutoffs.transcriptsBefore) {
        this.summaries.delete(key);
        summaries += 1;
      }
    }
    const audit = this.audit.get(ctx.tenantId) ?? [];
    const keptAudit = audit.filter((a) => a.at >= cutoffs.auditBefore);
    this.audit.set(ctx.tenantId, keptAudit);
    const scores = this.removeScores((s) => s.tenant === ctx.tenantId && s.record.calculatedAt < cutoffs.scoresBefore);
    return Promise.resolve({ transcriptTurns, summaries, auditEntries: audit.length - keptAudit.length, scores });
  }

  private removeScores(pred: (s: { tenant: string; record: ScoreRecord }) => boolean): number {
    const before = this.scores.length;
    const kept = this.scores.filter((s) => !pred(s));
    this.scores.splice(0, this.scores.length, ...kept);
    return before - kept.length;
  }

  appendScore(ctx: TenantContext, score: ScoreRecord): Promise<void> {
    this.check();
    if (this.scores.some((s) => s.tenant === ctx.tenantId && s.record.id === score.id)) {
      return Promise.reject(new Error('duplicate score id'));
    }
    this.scores.push({ tenant: ctx.tenantId, record: { ...score } });
    return Promise.resolve();
  }

  private tenantScores(ctx: TenantContext): ScoreRecord[] {
    return this.scores.filter((s) => s.tenant === ctx.tenantId).map((s) => s.record);
  }

  listScores(ctx: TenantContext, sessionId: string): Promise<ScoreRecord[]> {
    this.check();
    return Promise.resolve(this.tenantScores(ctx).filter((s) => s.sessionId === sessionId).map((s) => ({ ...s })));
  }

  listScoresByTrainee(ctx: TenantContext, traineeId: string): Promise<ScoreRecord[]> {
    this.check();
    return Promise.resolve(this.tenantScores(ctx).filter((s) => s.traineeId === traineeId).map((s) => ({ ...s })));
  }

  getScore(ctx: TenantContext, id: string): Promise<ScoreRecord | undefined> {
    this.check();
    const s = this.tenantScores(ctx).find((x) => x.id === id);
    return Promise.resolve(s ? { ...s } : undefined);
  }

  deleteTrainee(ctx: TenantContext, traineeId: string): Promise<TraineeDeletionCounts> {
    this.check();
    const counts: TraineeDeletionCounts = { sessions: 0, transcriptTurns: 0, consents: 0, scores: 0 };
    for (const [key, s] of [...this.sessions]) {
      if (s.tenantId !== ctx.tenantId || s.traineeId !== traineeId) continue;
      const sk = `${ctx.tenantId}|${s.id}`;
      counts.sessions += 1;
      counts.scores += this.removeScores((x) => x.tenant === ctx.tenantId && x.record.sessionId === s.id);
      counts.transcriptTurns += this.transcripts.get(sk)?.length ?? 0;
      counts.consents += this.consents.get(sk)?.length ?? 0;
      this.sessions.delete(key);
      this.byCallSid.delete(`${ctx.tenantId}|${s.callSid}`);
      this.events.delete(sk);
      this.scenarioEvents.delete(sk);
      this.transcripts.delete(sk);
      this.consents.delete(sk);
      this.summaries.delete(sk);
    }
    this.trainees.delete(`${ctx.tenantId}|${traineeId}`);
    return Promise.resolve(counts);
  }

  ping(): Promise<void> {
    return this.available ? Promise.resolve() : Promise.reject(new Error('session store unavailable'));
  }
}
