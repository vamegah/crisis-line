import { parseTenantSettings } from '../tenancy/settings.js';
import {
  DuplicatePinCodeError,
  SequenceConflictError,
  type AssignmentRecord,
  type AuditEntry,
  type CohortMember,
  type SessionSetup,
  type TraineePinRecord,
  type TenantRecord,
  type TenantSettings,
  type PhoneNumberRecord,
  type DraftRecord,
  type DraftUpdateResult,
  type CohortRecord,
  type TokenRecord,
  type UserRecord,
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
  private readonly users = new Map<string, UserRecord>(); // key: tenant|id
  private readonly tokens = new Map<string, TokenRecord>(); // key: hash
  private readonly cohorts = new Map<string, CohortRecord[]>(); // key: tenant
  private readonly members = new Map<string, CohortMember[]>(); // key: tenant
  private readonly pins = new Map<string, TraineePinRecord>(); // key: tenant|traineeId
  private readonly assignments = new Map<string, AssignmentRecord[]>(); // key: tenant
  private readonly tenants = new Map<string, TenantRecord>(); // key: id
  private readonly numbers = new Map<string, PhoneNumberRecord>(); // key: number
  private readonly drafts = new Map<string, DraftRecord>(); // key: tenant|id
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
    // Scenario and trainee are set at creation or by updateSessionSetup, never by save.
    this.sessions.set(key, {
      ...session,
      traineeId: current.traineeId,
      scenarioId: current.scenarioId,
      scenarioVersion: current.scenarioVersion,
    });
    return Promise.resolve();
  }

  updateSessionSetup(ctx: TenantContext, sessionId: string, setup: SessionSetup): Promise<SessionRecord | undefined> {
    this.check();
    const key = `${ctx.tenantId}|${sessionId}`;
    const current = this.sessions.get(key);
    if (current?.status !== 'CREATED') return Promise.resolve(undefined);
    const next: SessionRecord = {
      ...current,
      scenarioId: setup.scenarioId,
      scenarioVersion: setup.scenarioVersion,
      traineeId: setup.traineeId ?? current.traineeId,
    };
    this.sessions.set(key, next);
    return Promise.resolve({ ...next });
  }

  setTraineePin(ctx: TenantContext, pin: TraineePinRecord): Promise<void> {
    this.check();
    for (const [key, p] of this.pins) {
      if (key.startsWith(`${ctx.tenantId}|`) && p.code === pin.code && p.traineeId !== pin.traineeId) {
        return Promise.reject(new DuplicatePinCodeError());
      }
    }
    this.pins.set(`${ctx.tenantId}|${pin.traineeId}`, { ...pin });
    return Promise.resolve();
  }

  findPinByCode(ctx: TenantContext, code: string): Promise<TraineePinRecord | undefined> {
    this.check();
    for (const [key, p] of this.pins) {
      if (key.startsWith(`${ctx.tenantId}|`) && p.code === code) return Promise.resolve({ ...p });
    }
    return Promise.resolve(undefined);
  }

  deleteTraineePin(ctx: TenantContext, traineeId: string): Promise<boolean> {
    this.check();
    return Promise.resolve(this.pins.delete(`${ctx.tenantId}|${traineeId}`));
  }

  createAssignment(ctx: TenantContext, a: AssignmentRecord): Promise<{ assignment: AssignmentRecord; created: boolean }> {
    this.check();
    const list = this.assignments.get(ctx.tenantId) ?? [];
    const same = list.find(
      (x) => x.cohortId === a.cohortId && x.scenarioId === a.scenarioId && x.scenarioVersion === a.scenarioVersion && x.dueAt === a.dueAt,
    );
    if (same) return Promise.resolve({ assignment: { ...same }, created: false });
    if (list.some((x) => x.id === a.id)) return Promise.reject(new Error('duplicate assignment id'));
    this.assignments.set(ctx.tenantId, [...list, { ...a }]);
    return Promise.resolve({ assignment: { ...a }, created: true });
  }

  listAssignments(ctx: TenantContext): Promise<AssignmentRecord[]> {
    this.check();
    return Promise.resolve((this.assignments.get(ctx.tenantId) ?? []).map((a) => ({ ...a })));
  }

  private static copyTenant(t: TenantRecord): TenantRecord {
    return { ...t, settings: { ...t.settings, ...(t.settings.scenarioMenu ? { scenarioMenu: [...t.settings.scenarioMenu] } : {}) } };
  }

  createTenant(tenant: TenantRecord): Promise<void> {
    this.check();
    if (this.tenants.has(tenant.id)) return Promise.reject(new Error('duplicate tenant id'));
    try {
      this.tenants.set(tenant.id, InMemorySessionRepository.copyTenant({ ...tenant, settings: parseTenantSettings(tenant.settings) }));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    return Promise.resolve();
  }

  getTenant(id: string): Promise<TenantRecord | undefined> {
    this.check();
    const t = this.tenants.get(id);
    return Promise.resolve(t ? InMemorySessionRepository.copyTenant(t) : undefined);
  }

  listTenants(): Promise<TenantRecord[]> {
    this.check();
    return Promise.resolve([...this.tenants.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map((t) => InMemorySessionRepository.copyTenant(t)));
  }

  updateTenantSettings(id: string, settings: TenantSettings, updatedAt: string): Promise<boolean> {
    this.check();
    const t = this.tenants.get(id);
    if (!t) return Promise.resolve(false);
    try {
      this.tenants.set(id, InMemorySessionRepository.copyTenant({ ...t, settings: parseTenantSettings(settings), updatedAt }));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
    return Promise.resolve(true);
  }

  mapNumber(record: PhoneNumberRecord): Promise<void> {
    this.check();
    this.numbers.set(record.number, { ...record });
    return Promise.resolve();
  }

  unmapNumber(number: string): Promise<boolean> {
    this.check();
    return Promise.resolve(this.numbers.delete(number));
  }

  listNumbers(ctx: TenantContext): Promise<PhoneNumberRecord[]> {
    this.check();
    const out = [...this.numbers.values()].filter((n) => n.tenantId === ctx.tenantId).map((n) => ({ ...n }));
    return Promise.resolve(out.sort((a, b) => (a.number < b.number ? -1 : 1)));
  }

  findTenantForNumber(number: string): Promise<string | undefined> {
    this.check();
    return Promise.resolve(this.numbers.get(number)?.tenantId);
  }

  findTenantForCall(callSid: string): Promise<string | undefined> {
    this.check();
    for (const s of this.sessions.values()) if (s.callSid === callSid) return Promise.resolve(s.tenantId);
    return Promise.resolve(undefined);
  }

  createDraft(ctx: TenantContext, draft: DraftRecord): Promise<void> {
    this.check();
    const key = `${ctx.tenantId}|${draft.id}`;
    if (this.drafts.has(key)) return Promise.reject(new Error('duplicate draft id'));
    this.drafts.set(key, { ...draft });
    return Promise.resolve();
  }

  getDraft(ctx: TenantContext, id: string): Promise<DraftRecord | undefined> {
    this.check();
    const d = this.drafts.get(`${ctx.tenantId}|${id}`);
    return Promise.resolve(d ? { ...d } : undefined);
  }

  listDrafts(ctx: TenantContext): Promise<DraftRecord[]> {
    this.check();
    const out = [...this.drafts.entries()].filter(([k]) => k.startsWith(`${ctx.tenantId}|`)).map(([, d]) => ({ ...d }));
    return Promise.resolve(out.sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? 1 : -1) : a.updatedAt < b.updatedAt ? 1 : -1)));
  }

  updateDraft(
    ctx: TenantContext,
    id: string,
    expectedRevision: number,
    patch: { scenarioId: string; scenarioVersion: string; content: string; updatedBy: string; updatedAt: string },
  ): Promise<DraftUpdateResult> {
    this.check();
    const key = `${ctx.tenantId}|${id}`;
    const d = this.drafts.get(key);
    if (!d) return Promise.resolve({ ok: false, reason: 'not_found' });
    if (d.revision !== expectedRevision) return Promise.resolve({ ok: false, reason: 'conflict' });
    const next: DraftRecord = { ...d, ...patch, revision: d.revision + 1 };
    this.drafts.set(key, next);
    return Promise.resolve({ ok: true, draft: { ...next } });
  }

  markDraftExported(ctx: TenantContext, id: string, at: string): Promise<boolean> {
    this.check();
    const key = `${ctx.tenantId}|${id}`;
    const d = this.drafts.get(key);
    if (!d) return Promise.resolve(false);
    this.drafts.set(key, { ...d, status: 'exported', exportedAt: at });
    return Promise.resolve(true);
  }

  deleteDraft(ctx: TenantContext, id: string): Promise<boolean> {
    this.check();
    return Promise.resolve(this.drafts.delete(`${ctx.tenantId}|${id}`));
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
    this.pins.delete(`${ctx.tenantId}|${traineeId}`);
    this.members.set(
      ctx.tenantId,
      (this.members.get(ctx.tenantId) ?? []).filter((m) => !(m.kind === 'trainee' && m.memberId === traineeId)),
    );
    for (const [key, u] of this.users) {
      if (u.tenantId === ctx.tenantId && u.traineeId === traineeId) this.users.set(key, { ...u, traineeId: undefined });
    }
    return Promise.resolve(counts);
  }

  listSessions(ctx: TenantContext): Promise<SessionRecord[]> {
    this.check();
    const out = [...this.sessions.values()].filter((s) => s.tenantId === ctx.tenantId).map((s) => ({ ...s }));
    return Promise.resolve(out.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1)));
  }

  createUser(ctx: TenantContext, user: Omit<UserRecord, 'tenantId'>): Promise<UserRecord> {
    this.check();
    const key = `${ctx.tenantId}|${user.id}`;
    if (this.users.has(key)) return Promise.reject(new Error('duplicate user id'));
    const stored: UserRecord = { ...user, tenantId: ctx.tenantId };
    this.users.set(key, stored);
    return Promise.resolve({ ...stored });
  }

  findUser(ctx: TenantContext, id: string): Promise<UserRecord | undefined> {
    this.check();
    const u = this.users.get(`${ctx.tenantId}|${id}`);
    return Promise.resolve(u ? { ...u } : undefined);
  }

  listUsers(ctx: TenantContext): Promise<UserRecord[]> {
    this.check();
    return Promise.resolve([...this.users.values()].filter((u) => u.tenantId === ctx.tenantId).map((u) => ({ ...u })));
  }

  setUserTrainee(ctx: TenantContext, userId: string, traineeId: string | undefined): Promise<boolean> {
    this.check();
    const key = `${ctx.tenantId}|${userId}`;
    const u = this.users.get(key);
    if (!u) return Promise.resolve(false);
    this.users.set(key, { ...u, traineeId });
    return Promise.resolve(true);
  }

  createToken(ctx: TenantContext, token: Omit<TokenRecord, 'tenantId' | 'revokedAt'>): Promise<void> {
    this.check();
    if (this.tokens.has(token.hash)) return Promise.reject(new Error('duplicate token'));
    this.tokens.set(token.hash, { ...token, tenantId: ctx.tenantId, revokedAt: undefined });
    return Promise.resolve();
  }

  findTokenByHash(hash: string): Promise<TokenRecord | undefined> {
    this.check();
    const t = this.tokens.get(hash);
    return Promise.resolve(t ? { ...t } : undefined);
  }

  revokeToken(ctx: TenantContext, id: string, at: string): Promise<boolean> {
    this.check();
    for (const [hash, t] of this.tokens) {
      if (t.tenantId === ctx.tenantId && t.id === id) {
        this.tokens.set(hash, { ...t, revokedAt: t.revokedAt ?? at });
        return Promise.resolve(true);
      }
    }
    return Promise.resolve(false);
  }

  createCohort(ctx: TenantContext, cohort: CohortRecord): Promise<void> {
    this.check();
    const list = this.cohorts.get(ctx.tenantId) ?? [];
    if (list.some((c) => c.id === cohort.id)) return Promise.reject(new Error('duplicate cohort id'));
    this.cohorts.set(ctx.tenantId, [...list, { ...cohort }]);
    return Promise.resolve();
  }

  listCohorts(ctx: TenantContext): Promise<CohortRecord[]> {
    this.check();
    return Promise.resolve((this.cohorts.get(ctx.tenantId) ?? []).map((c) => ({ ...c })));
  }

  addCohortMember(ctx: TenantContext, member: CohortMember): Promise<void> {
    this.check();
    const list = this.members.get(ctx.tenantId) ?? [];
    if (!(this.cohorts.get(ctx.tenantId) ?? []).some((c) => c.id === member.cohortId)) {
      return Promise.reject(new Error('unknown cohort'));
    }
    if (!list.some((m) => m.cohortId === member.cohortId && m.kind === member.kind && m.memberId === member.memberId)) {
      this.members.set(ctx.tenantId, [...list, { ...member }]);
    }
    return Promise.resolve();
  }

  listCohortMembers(ctx: TenantContext, cohortId: string): Promise<CohortMember[]> {
    this.check();
    return Promise.resolve((this.members.get(ctx.tenantId) ?? []).filter((m) => m.cohortId === cohortId).map((m) => ({ ...m })));
  }

  traineeIdsForTrainer(ctx: TenantContext, trainerUserId: string): Promise<string[]> {
    this.check();
    const list = this.members.get(ctx.tenantId) ?? [];
    const cohorts = new Set(list.filter((m) => m.kind === 'trainer' && m.memberId === trainerUserId).map((m) => m.cohortId));
    const ids = list.filter((m) => m.kind === 'trainee' && cohorts.has(m.cohortId)).map((m) => m.memberId);
    return Promise.resolve([...new Set(ids)].sort());
  }

  ping(): Promise<void> {
    return this.available ? Promise.resolve() : Promise.reject(new Error('session store unavailable'));
  }
}
