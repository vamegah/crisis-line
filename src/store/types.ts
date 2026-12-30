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
  /**
   * Scenario id and version are fixed before the simulation starts (AC3.2): at creation, or by
   * the call setup menu while the session is still CREATED (G6).
   */
  readonly scenarioId: string;
  readonly scenarioVersion: string;
  status: SessionStatus;
  relaySessionId: string | undefined;
  connectionCount: number;
  readonly createdAt: string;
  updatedAt: string;
  endedAt: string | undefined;
  endReason: string | undefined;
  /** Pseudonymous trainee id (random, not derived from the phone number). Unset when unknown. */
  readonly traineeId: string | undefined;
  /** Transcript consent (AC2.5). Nothing is written to `transcript_turns` unless `granted`. */
  consentStatus: ConsentStatus;
}

export type ConsentStatus = 'pending' | 'granted' | 'declined';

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
  traineeId?: string;
}

export interface SessionRepository {
  /** Returns the existing session for (tenant, callSid) or creates it. Idempotent. */
  getOrCreateByCallSid(ctx: TenantContext, input: NewSessionInput): Promise<{ session: SessionRecord; created: boolean }>;
  findByCallSid(ctx: TenantContext, callSid: string): Promise<SessionRecord | undefined>;
  findById(ctx: TenantContext, id: string): Promise<SessionRecord | undefined>;
  save(ctx: TenantContext, session: SessionRecord): Promise<void>;
  appendEvent(ctx: TenantContext, event: Omit<LifecycleEvent, 'seq' | 'tenantId'>): Promise<LifecycleEvent>;
  listEvents(ctx: TenantContext, sessionId: string): Promise<LifecycleEvent[]>;
  /**
   * G6/G13: sets the scenario and trainee chosen during call setup (PIN and menu). Applies only
   * while the session is still CREATED, before the simulation starts; returns undefined
   * otherwise. `save` never changes these fields.
   */
  updateSessionSetup(ctx: TenantContext, sessionId: string, setup: SessionSetup): Promise<SessionRecord | undefined>;
  /** Readiness probe. Throws if the store is unavailable. */
  ping(): Promise<void>;
}

export interface SessionSetup {
  scenarioId: string;
  scenarioVersion: string;
  /** Undefined leaves the trainee link unchanged. */
  traineeId: string | undefined;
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

export interface TraineeRecord {
  readonly id: string;
  readonly tenantId: string;
  /** HMAC of the caller number with a server secret. The raw number is never stored. */
  readonly callerKey: string;
  readonly createdAt: string;
}

export interface ConsentRecord {
  readonly sessionId: string;
  readonly kind: 'transcript';
  /** `none` means no usable answer was given; it is recorded as declined. */
  readonly method: 'dtmf' | 'voice' | 'none';
  readonly outcome: 'granted' | 'declined';
  readonly at: string;
}

/** One persisted transcript turn. `text` is always redacted before it reaches the store. */
export interface TranscriptTurn {
  readonly sessionId: string;
  /** Engine turn id (`T<seq>` trainee, `N<seq>` npc) or `G<seq>` for a handoff greeting. */
  readonly turnId: string;
  readonly speaker: 'trainee' | 'npc';
  readonly characterId: string | undefined;
  readonly text: string;
  readonly at: string;
}

export interface SessionSummary {
  readonly sessionId: string;
  readonly summary: string;
  readonly at: string;
}

/**
 * Audit entry. Append-only by application convention (no UPDATE; DELETE only by the retention
 * purge). SQLite does not enforce this, so it is not called immutable (AC7.7).
 * `details` is JSON with ids and counts only: never names, numbers or speech.
 */
export interface AuditEntry {
  readonly seq: number;
  readonly actor: string;
  readonly action: string;
  readonly target: string;
  readonly details: string;
  readonly correlationId: string | undefined;
  readonly at: string;
}

export interface PurgeCutoffs {
  /** Transcript turns and summaries older than this ISO time are deleted. */
  transcriptsBefore: string;
  /** Audit entries older than this ISO time are deleted. */
  auditBefore: string;
  /** Score records calculated before this ISO time are deleted. */
  scoresBefore: string;
}

export interface PurgeCounts {
  transcriptTurns: number;
  summaries: number;
  auditEntries: number;
  scores: number;
}

export interface TraineeDeletionCounts {
  sessions: number;
  transcriptTurns: number;
  consents: number;
  scores: number;
}

/**
 * One scoring run (AC8.6, AC8.9). Append-only: a re-score adds a record that names the one it
 * supersedes. `result` is the canonical JSON of the scorer output; it holds turn ids, never
 * transcript text.
 */
export interface ScoreRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly traineeId: string | undefined;
  readonly rubricId: string;
  readonly rubricVersion: string;
  readonly status: 'scored' | 'not_scorable';
  readonly overallPercent: number | undefined;
  readonly result: string;
  readonly resultHash: string;
  readonly reason: 'session_end' | 'rescore';
  readonly supersedes: string | undefined;
  readonly correlationId: string;
  readonly calculatedAt: string;
}

export interface ScoreRepository {
  appendScore(ctx: TenantContext, score: ScoreRecord): Promise<void>;
  /** Oldest first. */
  listScores(ctx: TenantContext, sessionId: string): Promise<ScoreRecord[]>;
  /** Oldest first. */
  listScoresByTrainee(ctx: TenantContext, traineeId: string): Promise<ScoreRecord[]>;
  getScore(ctx: TenantContext, id: string): Promise<ScoreRecord | undefined>;
}

export interface PrivacyRepository {
  /** Idempotent per (tenant, callerKey). */
  getOrCreateTrainee(ctx: TenantContext, input: { callerKey: string; newId: string; now: string }): Promise<TraineeRecord>;
  findTrainee(ctx: TenantContext, id: string): Promise<TraineeRecord | undefined>;
  listSessionsByTrainee(ctx: TenantContext, traineeId: string): Promise<SessionRecord[]>;
  recordConsent(ctx: TenantContext, consent: ConsentRecord): Promise<void>;
  listConsents(ctx: TenantContext, sessionId: string): Promise<ConsentRecord[]>;
  appendTranscript(ctx: TenantContext, turn: TranscriptTurn): Promise<void>;
  listTranscript(ctx: TenantContext, sessionId: string): Promise<TranscriptTurn[]>;
  saveSummary(ctx: TenantContext, summary: SessionSummary): Promise<void>;
  getSummary(ctx: TenantContext, sessionId: string): Promise<SessionSummary | undefined>;
  appendAudit(ctx: TenantContext, entry: Omit<AuditEntry, 'seq'>): Promise<AuditEntry>;
  listAudit(ctx: TenantContext): Promise<AuditEntry[]>;
  purgeExpired(ctx: TenantContext, cutoffs: PurgeCutoffs): Promise<PurgeCounts>;
  /** Deletes the trainee, their sessions and everything recorded for those sessions. */
  deleteTrainee(ctx: TenantContext, traineeId: string): Promise<TraineeDeletionCounts>;
}

export type Role = 'trainee' | 'trainer' | 'scenario_author' | 'tenant_admin';
export const ROLES: readonly Role[] = ['trainee', 'trainer', 'scenario_author', 'tenant_admin'];

/** Dashboard user. `label` is chosen by the admin; it should not be a real name or email. */
export interface UserRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly role: Role;
  readonly label: string;
  /** For trainee users: the trainee record whose calls they may see. */
  readonly traineeId: string | undefined;
  readonly createdAt: string;
}

/** Bearer token. Only the SHA-256 hash of the token is stored. */
export interface TokenRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly hash: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | undefined;
}

export interface CohortRecord {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
}

/** Trainers are members by user id; trainees by trainee id. */
export interface CohortMember {
  readonly cohortId: string;
  readonly kind: 'trainer' | 'trainee';
  readonly memberId: string;
}

export interface AccessRepository {
  createUser(ctx: TenantContext, user: Omit<UserRecord, 'tenantId'>): Promise<UserRecord>;
  findUser(ctx: TenantContext, id: string): Promise<UserRecord | undefined>;
  listUsers(ctx: TenantContext): Promise<UserRecord[]>;
  /** Returns false if the user does not exist in the tenant. */
  setUserTrainee(ctx: TenantContext, userId: string, traineeId: string | undefined): Promise<boolean>;
  createToken(ctx: TenantContext, token: Omit<TokenRecord, 'tenantId' | 'revokedAt'>): Promise<void>;
  /**
   * The only lookup not scoped by a tenant: the token is what establishes the tenant (AC9.5).
   */
  findTokenByHash(hash: string): Promise<TokenRecord | undefined>;
  revokeToken(ctx: TenantContext, id: string, at: string): Promise<boolean>;
  createCohort(ctx: TenantContext, cohort: CohortRecord): Promise<void>;
  listCohorts(ctx: TenantContext): Promise<CohortRecord[]>;
  addCohortMember(ctx: TenantContext, member: CohortMember): Promise<void>;
  listCohortMembers(ctx: TenantContext, cohortId: string): Promise<CohortMember[]>;
  /** Trainee ids in every cohort the trainer belongs to. */
  traineeIdsForTrainer(ctx: TenantContext, trainerUserId: string): Promise<string[]>;
}

/**
 * G13: phone PIN for a trainee. The caller types `code` (4 digits, unique per tenant, used for
 * lookup) followed by the 4-digit PIN. Only a scrypt hash of the PIN is stored.
 */
export interface TraineePinRecord {
  readonly traineeId: string;
  readonly code: string;
  /** base64 scrypt output. */
  readonly hash: string;
  /** base64 random salt. */
  readonly salt: string;
  /** Parameters used, for example `scrypt:N=16384,r=8,p=1,len=32`. */
  readonly params: string;
  readonly createdAt: string;
}

export class DuplicatePinCodeError extends Error {
  constructor() {
    super('PIN code already in use in this tenant');
    this.name = 'DuplicatePinCodeError';
  }
}

export interface PinRepository {
  /** Replaces the trainee's PIN. Throws DuplicatePinCodeError if another trainee uses the code. */
  setTraineePin(ctx: TenantContext, pin: TraineePinRecord): Promise<void>;
  findPinByCode(ctx: TenantContext, code: string): Promise<TraineePinRecord | undefined>;
  deleteTraineePin(ctx: TenantContext, traineeId: string): Promise<boolean>;
}

/** G6: a scenario version a cohort must complete before a deadline. */
export interface AssignmentRecord {
  readonly id: string;
  readonly cohortId: string;
  readonly scenarioId: string;
  readonly scenarioVersion: string;
  readonly dueAt: string;
  /** `user:<id>`. */
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface AssignmentRepository {
  /**
   * Idempotent per (tenant, cohort, scenario version, due time): a repeat returns the existing
   * assignment with `created: false`.
   */
  createAssignment(ctx: TenantContext, a: AssignmentRecord): Promise<{ assignment: AssignmentRecord; created: boolean }>;
  /** Oldest first. */
  listAssignments(ctx: TenantContext): Promise<AssignmentRecord[]>;
}

/**
 * G10 per-tenant settings (decision 0011). Every field is optional; an unset field uses the
 * server's environment value. The default tenant needs no row.
 */
export interface TenantSettings {
  transcriptRetentionDays?: number;
  auditRetentionDays?: number;
  scoreRetentionDays?: number;
  maxConcurrentCalls?: number;
  maxConcurrentCallsPerCaller?: number;
  autoEnrollCohortId?: string;
  /** Ordered `id@version` keys for the phone menu; also the scenarios the tenant may assign. */
  scenarioMenu?: string[];
}

export interface TenantRecord {
  readonly id: string;
  readonly name: string;
  readonly settings: TenantSettings;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A Twilio number of the organization (not personal data), in E.164. */
export interface PhoneNumberRecord {
  readonly number: string;
  readonly tenantId: string;
  readonly createdAt: string;
}

export interface TenantRepository {
  /** Rejects a duplicate id. */
  createTenant(tenant: TenantRecord): Promise<void>;
  getTenant(id: string): Promise<TenantRecord | undefined>;
  listTenants(): Promise<TenantRecord[]>;
  /** Replaces all settings. Returns false if the tenant does not exist. */
  updateTenantSettings(id: string, settings: TenantSettings, updatedAt: string): Promise<boolean>;
  /** Maps or re-maps a number. */
  mapNumber(record: PhoneNumberRecord): Promise<void>;
  unmapNumber(number: string): Promise<boolean>;
  listNumbers(ctx: TenantContext): Promise<PhoneNumberRecord[]>;
  /**
   * Lookups without a tenant filter, like `findTokenByHash`: they are what establish the tenant
   * of a call. Used only behind a validated Twilio signature.
   */
  findTenantForNumber(number: string): Promise<string | undefined>;
  findTenantForCall(callSid: string): Promise<string | undefined>;
}

/** G11 scenario draft (decision 0012). `content` is the JSON of the draft bundle. */
export interface DraftRecord {
  readonly id: string;
  /** From the scenario part when it parsed, else what the author typed (may be empty). */
  readonly scenarioId: string;
  readonly scenarioVersion: string;
  readonly content: string;
  /** Starts at 1; every save adds 1. Saves must name the revision they were based on. */
  readonly revision: number;
  readonly status: 'draft' | 'exported';
  readonly createdBy: string;
  readonly updatedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly exportedAt: string | undefined;
}

export type DraftUpdateResult = { ok: true; draft: DraftRecord } | { ok: false; reason: 'not_found' | 'conflict' };

export interface DraftRepository {
  createDraft(ctx: TenantContext, draft: DraftRecord): Promise<void>;
  getDraft(ctx: TenantContext, id: string): Promise<DraftRecord | undefined>;
  /** Newest change first. */
  listDrafts(ctx: TenantContext): Promise<DraftRecord[]>;
  /** Saves only if the stored revision equals `expectedRevision`; the revision then goes up by 1. */
  updateDraft(
    ctx: TenantContext,
    id: string,
    expectedRevision: number,
    patch: { scenarioId: string; scenarioVersion: string; content: string; updatedBy: string; updatedAt: string },
  ): Promise<DraftUpdateResult>;
  markDraftExported(ctx: TenantContext, id: string, at: string): Promise<boolean>;
  deleteDraft(ctx: TenantContext, id: string): Promise<boolean>;
}

export interface SessionListing {
  /** All sessions of the tenant, newest first. */
  listSessions(ctx: TenantContext): Promise<SessionRecord[]>;
}

export type Store = SessionRepository &
  SessionListing &
  ScenarioEventRepository &
  PrivacyRepository &
  ScoreRepository &
  AccessRepository &
  PinRepository &
  AssignmentRepository &
  TenantRepository &
  DraftRepository;
