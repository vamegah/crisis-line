import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SessionStatus } from '../simulation/lifecycle.js';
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
  type ConsentStatus,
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
 * SQLite store using Node's built-in `node:sqlite` (no native dependency).
 * Every query filters by tenant_id; the tenant comes from TenantContext, never from a request.
 * Event and audit tables are append-only by application convention: the code never UPDATEs them,
 * and DELETEs only for the retention purge and trainee deletion (R7.4, R7.5). SQLite does not
 * enforce this, so the store is not called immutable.
 */

interface Migration {
  version: number;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE sessions (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        call_sid TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        scenario_id TEXT NOT NULL,
        scenario_version TEXT NOT NULL,
        status TEXT NOT NULL,
        relay_session_id TEXT,
        connection_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ended_at TEXT,
        end_reason TEXT,
        PRIMARY KEY (tenant_id, id),
        UNIQUE (tenant_id, call_sid)
      );
      CREATE TABLE lifecycle_events (
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        from_status TEXT,
        to_status TEXT,
        reason TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, session_id, seq)
      );
      CREATE TABLE scenario_events (
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        records TEXT NOT NULL,
        state_hash TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, session_id, seq)
      );
    `,
  },
  {
    // Phase 5: trainees, consent, transcripts, summaries, audit log (R7, AC2.5).
    version: 2,
    sql: `
      ALTER TABLE sessions ADD COLUMN trainee_id TEXT;
      ALTER TABLE sessions ADD COLUMN consent_status TEXT NOT NULL DEFAULT 'pending';
      CREATE INDEX sessions_by_trainee ON sessions (tenant_id, trainee_id);
      CREATE TABLE trainees (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        caller_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id),
        UNIQUE (tenant_id, caller_key)
      );
      CREATE TABLE consents (
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        method TEXT NOT NULL,
        outcome TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX consents_by_session ON consents (tenant_id, session_id);
      CREATE TABLE transcript_turns (
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        idx INTEGER NOT NULL,
        turn_id TEXT NOT NULL,
        speaker TEXT NOT NULL,
        character_id TEXT,
        text TEXT NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, session_id, idx)
      );
      CREATE INDEX transcript_by_time ON transcript_turns (tenant_id, at);
      CREATE TABLE session_summaries (
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, session_id)
      );
      CREATE TABLE audit_log (
        tenant_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        details TEXT NOT NULL,
        correlation_id TEXT,
        at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, seq)
      );
      CREATE TABLE audit_seq (
        tenant_id TEXT PRIMARY KEY,
        last_seq INTEGER NOT NULL
      );
    `,
  },
  {
    // Phase 6: append-only score records (R8, AC8.9).
    version: 3,
    sql: `
      CREATE TABLE scores (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        trainee_id TEXT,
        rubric_id TEXT NOT NULL,
        rubric_version TEXT NOT NULL,
        status TEXT NOT NULL,
        overall_percent REAL,
        result TEXT NOT NULL,
        result_hash TEXT NOT NULL,
        reason TEXT NOT NULL,
        supersedes TEXT,
        correlation_id TEXT NOT NULL,
        calculated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE INDEX scores_by_session ON scores (tenant_id, session_id);
      CREATE INDEX scores_by_trainee ON scores (tenant_id, trainee_id);
    `,
  },
  {
    // Phase 7: dashboard users, bearer tokens (hash only), cohorts (R9).
    version: 4,
    sql: `
      CREATE TABLE users (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        role TEXT NOT NULL,
        label TEXT NOT NULL,
        trainee_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE TABLE api_tokens (
        hash TEXT PRIMARY KEY,
        id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE INDEX api_tokens_by_id ON api_tokens (tenant_id, id);
      CREATE TABLE cohorts (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE TABLE cohort_members (
        tenant_id TEXT NOT NULL,
        cohort_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        member_id TEXT NOT NULL,
        PRIMARY KEY (tenant_id, cohort_id, kind, member_id)
      );
    `,
  },
  {
    // G13 phone PINs (scrypt hash only) and G6 scenario assignments.
    version: 5,
    sql: `
      CREATE TABLE trainee_pins (
        tenant_id TEXT NOT NULL,
        trainee_id TEXT NOT NULL,
        code TEXT NOT NULL,
        hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        params TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, trainee_id),
        UNIQUE (tenant_id, code)
      );
      CREATE TABLE assignments (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        cohort_id TEXT NOT NULL,
        scenario_id TEXT NOT NULL,
        scenario_version TEXT NOT NULL,
        due_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id),
        UNIQUE (tenant_id, cohort_id, scenario_id, scenario_version, due_at)
      );
    `,
  },
  {
    // G10: tenants with optional settings (JSON, validated on read) and number-to-tenant mapping.
    version: 6,
    sql: `
      CREATE TABLE tenants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        settings TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE phone_numbers (
        number TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX phone_numbers_by_tenant ON phone_numbers (tenant_id);
      CREATE INDEX sessions_by_call_sid ON sessions (call_sid);
    `,
  },
  {
    // G11: scenario drafts edited in the dashboard; never loaded by calls.
    version: 7,
    sql: `
      CREATE TABLE scenario_drafts (
        tenant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        scenario_id TEXT NOT NULL,
        scenario_version TEXT NOT NULL,
        content TEXT NOT NULL,
        revision INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        exported_at TEXT,
        PRIMARY KEY (tenant_id, id)
      );
    `,
  },
];

type Row = Record<string, unknown>;

function str(row: Row, key: string): string {
  const v = row[key];
  if (typeof v !== 'string') throw new Error(`column ${key} is not text`);
  return v;
}
function optStr(row: Row, key: string): string | undefined {
  const v = row[key];
  return typeof v === 'string' ? v : undefined;
}
function num(row: Row, key: string): number {
  const v = row[key];
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  throw new Error(`column ${key} is not a number`);
}

function toSession(row: Row): SessionRecord {
  return {
    id: str(row, 'id'),
    tenantId: str(row, 'tenant_id'),
    callSid: str(row, 'call_sid'),
    correlationId: str(row, 'correlation_id'),
    scenarioId: str(row, 'scenario_id'),
    scenarioVersion: str(row, 'scenario_version'),
    status: str(row, 'status') as SessionStatus,
    relaySessionId: optStr(row, 'relay_session_id'),
    connectionCount: num(row, 'connection_count'),
    createdAt: str(row, 'created_at'),
    updatedAt: str(row, 'updated_at'),
    endedAt: optStr(row, 'ended_at'),
    endReason: optStr(row, 'end_reason'),
    traineeId: optStr(row, 'trainee_id'),
    consentStatus: str(row, 'consent_status') as ConsentStatus,
  };
}

function toTranscript(r: Row): TranscriptTurn {
  return {
    sessionId: str(r, 'session_id'),
    turnId: str(r, 'turn_id'),
    speaker: str(r, 'speaker') as TranscriptTurn['speaker'],
    characterId: optStr(r, 'character_id'),
    text: str(r, 'text'),
    at: str(r, 'at'),
  };
}

function toUser(r: Row): UserRecord {
  return {
    id: str(r, 'id'),
    tenantId: str(r, 'tenant_id'),
    role: str(r, 'role') as UserRecord['role'],
    label: str(r, 'label'),
    traineeId: optStr(r, 'trainee_id'),
    createdAt: str(r, 'created_at'),
  };
}

function toScore(r: Row): ScoreRecord {
  const pct = r.overall_percent;
  return {
    id: str(r, 'id'),
    sessionId: str(r, 'session_id'),
    traineeId: optStr(r, 'trainee_id'),
    rubricId: str(r, 'rubric_id'),
    rubricVersion: str(r, 'rubric_version'),
    status: str(r, 'status') as ScoreRecord['status'],
    overallPercent: typeof pct === 'number' ? pct : undefined,
    result: str(r, 'result'),
    resultHash: str(r, 'result_hash'),
    reason: str(r, 'reason') as ScoreRecord['reason'],
    supersedes: optStr(r, 'supersedes'),
    correlationId: str(r, 'correlation_id'),
    calculatedAt: str(r, 'calculated_at'),
  };
}

function toDraft(r: Row): DraftRecord {
  return {
    id: str(r, 'id'),
    scenarioId: str(r, 'scenario_id'),
    scenarioVersion: str(r, 'scenario_version'),
    content: str(r, 'content'),
    revision: num(r, 'revision'),
    status: str(r, 'status') as DraftRecord['status'],
    createdBy: str(r, 'created_by'),
    updatedBy: str(r, 'updated_by'),
    createdAt: str(r, 'created_at'),
    updatedAt: str(r, 'updated_at'),
    exportedAt: optStr(r, 'exported_at'),
  };
}

function toTenant(r: Row): TenantRecord {
  return {
    id: str(r, 'id'),
    name: str(r, 'name'),
    settings: parseTenantSettings(JSON.parse(str(r, 'settings'))),
    createdAt: str(r, 'created_at'),
    updatedAt: str(r, 'updated_at'),
  };
}

function toAssignment(r: Row): AssignmentRecord {
  return {
    id: str(r, 'id'),
    cohortId: str(r, 'cohort_id'),
    scenarioId: str(r, 'scenario_id'),
    scenarioVersion: str(r, 'scenario_version'),
    dueAt: str(r, 'due_at'),
    createdBy: str(r, 'created_by'),
    createdAt: str(r, 'created_at'),
  };
}

function toAudit(r: Row): AuditEntry {
  return {
    seq: num(r, 'seq'),
    actor: str(r, 'actor'),
    action: str(r, 'action'),
    target: str(r, 'target'),
    details: str(r, 'details'),
    correlationId: optStr(r, 'correlation_id'),
    at: str(r, 'at'),
  };
}

export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  private closed = false;

  /** `path` may be ':memory:' for tests. Parent folders are created for file paths. */
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const applied = new Set(
      this.db.prepare('SELECT version FROM schema_migrations').all().map((r) => num(r, 'version')),
    );
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      this.tx(() => {
        this.db.exec(m.sql);
        this.db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, new Date().toISOString());
      });
    }
  }

  /** Applied migration versions, for tests and diagnostics. */
  schemaVersions(): number[] {
    return this.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => num(r, 'version'));
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }

  getOrCreateByCallSid(ctx: TenantContext, input: NewSessionInput): Promise<{ session: SessionRecord; created: boolean }> {
    return Promise.resolve(
      this.tx(() => {
        const existing = this.db
          .prepare('SELECT * FROM sessions WHERE tenant_id = ? AND call_sid = ?')
          .get(ctx.tenantId, input.callSid);
        if (existing) return { session: toSession(existing), created: false };
        this.db
          .prepare(
            `INSERT INTO sessions (tenant_id, id, call_sid, correlation_id, scenario_id, scenario_version, status,
               connection_count, created_at, updated_at, trainee_id, consent_status)
             VALUES (?, ?, ?, ?, ?, ?, 'CREATED', 0, ?, ?, ?, 'pending')`,
          )
          .run(
            ctx.tenantId,
            input.newId,
            input.callSid,
            input.correlationId,
            input.scenarioId,
            input.scenarioVersion,
            input.now,
            input.now,
            input.traineeId ?? null,
          );
        const row = this.db.prepare('SELECT * FROM sessions WHERE tenant_id = ? AND id = ?').get(ctx.tenantId, input.newId);
        if (!row) throw new Error('session insert failed');
        return { session: toSession(row), created: true };
      }),
    );
  }

  findByCallSid(ctx: TenantContext, callSid: string): Promise<SessionRecord | undefined> {
    const row = this.db.prepare('SELECT * FROM sessions WHERE tenant_id = ? AND call_sid = ?').get(ctx.tenantId, callSid);
    return Promise.resolve(row ? toSession(row) : undefined);
  }

  findById(ctx: TenantContext, id: string): Promise<SessionRecord | undefined> {
    const row = this.db.prepare('SELECT * FROM sessions WHERE tenant_id = ? AND id = ?').get(ctx.tenantId, id);
    return Promise.resolve(row ? toSession(row) : undefined);
  }

  save(ctx: TenantContext, s: SessionRecord): Promise<void> {
    if (s.tenantId !== ctx.tenantId) return Promise.reject(new Error('tenant mismatch on save'));
    const result = this.db
      .prepare(
        `UPDATE sessions SET status = ?, relay_session_id = ?, connection_count = ?, updated_at = ?, ended_at = ?, end_reason = ?,
           consent_status = ?
         WHERE tenant_id = ? AND id = ?`,
      )
      .run(
        s.status,
        s.relaySessionId ?? null,
        s.connectionCount,
        s.updatedAt,
        s.endedAt ?? null,
        s.endReason ?? null,
        s.consentStatus,
        ctx.tenantId,
        s.id,
      );
    return Number(result.changes) === 1 ? Promise.resolve() : Promise.reject(new Error('unknown session'));
  }

  updateSessionSetup(ctx: TenantContext, sessionId: string, setup: SessionSetup): Promise<SessionRecord | undefined> {
    const r = this.db
      .prepare(
        `UPDATE sessions SET scenario_id = ?, scenario_version = ?, trainee_id = COALESCE(?, trainee_id)
         WHERE tenant_id = ? AND id = ? AND status = 'CREATED'`,
      )
      .run(setup.scenarioId, setup.scenarioVersion, setup.traineeId ?? null, ctx.tenantId, sessionId);
    if (Number(r.changes) !== 1) return Promise.resolve(undefined);
    return this.findById(ctx, sessionId);
  }

  setTraineePin(ctx: TenantContext, p: TraineePinRecord): Promise<void> {
    try {
      this.db
        .prepare(
          `INSERT INTO trainee_pins (tenant_id, trainee_id, code, hash, salt, params, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, trainee_id) DO UPDATE SET code = excluded.code, hash = excluded.hash, salt = excluded.salt,
             params = excluded.params, created_at = excluded.created_at`,
        )
        .run(ctx.tenantId, p.traineeId, p.code, p.hash, p.salt, p.params, p.createdAt);
      return Promise.resolve();
    } catch (err) {
      if (err instanceof Error && /UNIQUE/i.test(err.message)) return Promise.reject(new DuplicatePinCodeError());
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  findPinByCode(ctx: TenantContext, code: string): Promise<TraineePinRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM trainee_pins WHERE tenant_id = ? AND code = ?').get(ctx.tenantId, code);
    return Promise.resolve(
      r
        ? {
            traineeId: str(r, 'trainee_id'),
            code: str(r, 'code'),
            hash: str(r, 'hash'),
            salt: str(r, 'salt'),
            params: str(r, 'params'),
            createdAt: str(r, 'created_at'),
          }
        : undefined,
    );
  }

  deleteTraineePin(ctx: TenantContext, traineeId: string): Promise<boolean> {
    const r = this.db.prepare('DELETE FROM trainee_pins WHERE tenant_id = ? AND trainee_id = ?').run(ctx.tenantId, traineeId);
    return Promise.resolve(Number(r.changes) > 0);
  }

  createAssignment(ctx: TenantContext, a: AssignmentRecord): Promise<{ assignment: AssignmentRecord; created: boolean }> {
    return Promise.resolve(
      this.tx(() => {
        const r = this.db
          .prepare(
            `INSERT OR IGNORE INTO assignments (tenant_id, id, cohort_id, scenario_id, scenario_version, due_at, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(ctx.tenantId, a.id, a.cohortId, a.scenarioId, a.scenarioVersion, a.dueAt, a.createdBy, a.createdAt);
        const row = this.db
          .prepare('SELECT * FROM assignments WHERE tenant_id = ? AND cohort_id = ? AND scenario_id = ? AND scenario_version = ? AND due_at = ?')
          .get(ctx.tenantId, a.cohortId, a.scenarioId, a.scenarioVersion, a.dueAt);
        if (!row) throw new Error('duplicate assignment id');
        return { assignment: toAssignment(row), created: Number(r.changes) === 1 };
      }),
    );
  }

  listAssignments(ctx: TenantContext): Promise<AssignmentRecord[]> {
    const rows = this.db.prepare('SELECT * FROM assignments WHERE tenant_id = ? ORDER BY created_at, id').all(ctx.tenantId);
    return Promise.resolve(rows.map(toAssignment));
  }

  createTenant(t: TenantRecord): Promise<void> {
    try {
      this.db
        .prepare('INSERT INTO tenants (id, name, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(t.id, t.name, JSON.stringify(parseTenantSettings(t.settings)), t.createdAt, t.updatedAt);
      return Promise.resolve();
    } catch (err) {
      if (err instanceof Error && /UNIQUE|PRIMARY KEY/i.test(err.message)) return Promise.reject(new Error('duplicate tenant id'));
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  getTenant(id: string): Promise<TenantRecord | undefined> {
    const row = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    return Promise.resolve(row ? toTenant(row) : undefined);
  }

  listTenants(): Promise<TenantRecord[]> {
    return Promise.resolve(this.db.prepare('SELECT * FROM tenants ORDER BY id').all().map(toTenant));
  }

  updateTenantSettings(id: string, settings: TenantSettings, updatedAt: string): Promise<boolean> {
    try {
      const r = this.db
        .prepare('UPDATE tenants SET settings = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(parseTenantSettings(settings)), updatedAt, id);
      return Promise.resolve(Number(r.changes) === 1);
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  mapNumber(p: PhoneNumberRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO phone_numbers (number, tenant_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT (number) DO UPDATE SET tenant_id = excluded.tenant_id, created_at = excluded.created_at`,
      )
      .run(p.number, p.tenantId, p.createdAt);
    return Promise.resolve();
  }

  unmapNumber(number: string): Promise<boolean> {
    return Promise.resolve(Number(this.db.prepare('DELETE FROM phone_numbers WHERE number = ?').run(number).changes) > 0);
  }

  listNumbers(ctx: TenantContext): Promise<PhoneNumberRecord[]> {
    const rows = this.db.prepare('SELECT * FROM phone_numbers WHERE tenant_id = ? ORDER BY number').all(ctx.tenantId);
    return Promise.resolve(rows.map((r) => ({ number: str(r, 'number'), tenantId: str(r, 'tenant_id'), createdAt: str(r, 'created_at') })));
  }

  findTenantForNumber(number: string): Promise<string | undefined> {
    const row = this.db.prepare('SELECT tenant_id FROM phone_numbers WHERE number = ?').get(number);
    return Promise.resolve(row ? str(row, 'tenant_id') : undefined);
  }

  findTenantForCall(callSid: string): Promise<string | undefined> {
    const row = this.db.prepare('SELECT tenant_id FROM sessions WHERE call_sid = ? LIMIT 1').get(callSid);
    return Promise.resolve(row ? str(row, 'tenant_id') : undefined);
  }

  createDraft(ctx: TenantContext, d: DraftRecord): Promise<void> {
    try {
      this.db
        .prepare(
          `INSERT INTO scenario_drafts (tenant_id, id, scenario_id, scenario_version, content, revision, status, created_by, updated_by,
             created_at, updated_at, exported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(ctx.tenantId, d.id, d.scenarioId, d.scenarioVersion, d.content, d.revision, d.status, d.createdBy, d.updatedBy, d.createdAt, d.updatedAt, d.exportedAt ?? null);
      return Promise.resolve();
    } catch (err) {
      if (err instanceof Error && /UNIQUE|PRIMARY KEY/i.test(err.message)) return Promise.reject(new Error('duplicate draft id'));
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  getDraft(ctx: TenantContext, id: string): Promise<DraftRecord | undefined> {
    const row = this.db.prepare('SELECT * FROM scenario_drafts WHERE tenant_id = ? AND id = ?').get(ctx.tenantId, id);
    return Promise.resolve(row ? toDraft(row) : undefined);
  }

  listDrafts(ctx: TenantContext): Promise<DraftRecord[]> {
    const rows = this.db.prepare('SELECT * FROM scenario_drafts WHERE tenant_id = ? ORDER BY updated_at DESC, id DESC').all(ctx.tenantId);
    return Promise.resolve(rows.map(toDraft));
  }

  updateDraft(
    ctx: TenantContext,
    id: string,
    expectedRevision: number,
    p: { scenarioId: string; scenarioVersion: string; content: string; updatedBy: string; updatedAt: string },
  ): Promise<DraftUpdateResult> {
    return Promise.resolve(
      this.tx((): DraftUpdateResult => {
        const r = this.db
          .prepare(
            `UPDATE scenario_drafts SET scenario_id = ?, scenario_version = ?, content = ?, updated_by = ?, updated_at = ?, revision = revision + 1
             WHERE tenant_id = ? AND id = ? AND revision = ?`,
          )
          .run(p.scenarioId, p.scenarioVersion, p.content, p.updatedBy, p.updatedAt, ctx.tenantId, id, expectedRevision);
        const row = this.db.prepare('SELECT * FROM scenario_drafts WHERE tenant_id = ? AND id = ?').get(ctx.tenantId, id);
        if (!row) return { ok: false, reason: 'not_found' };
        return Number(r.changes) === 1 ? { ok: true, draft: toDraft(row) } : { ok: false, reason: 'conflict' };
      }),
    );
  }

  markDraftExported(ctx: TenantContext, id: string, at: string): Promise<boolean> {
    const r = this.db.prepare("UPDATE scenario_drafts SET status = 'exported', exported_at = ? WHERE tenant_id = ? AND id = ?").run(at, ctx.tenantId, id);
    return Promise.resolve(Number(r.changes) === 1);
  }

  deleteDraft(ctx: TenantContext, id: string): Promise<boolean> {
    const r = this.db.prepare('DELETE FROM scenario_drafts WHERE tenant_id = ? AND id = ?').run(ctx.tenantId, id);
    return Promise.resolve(Number(r.changes) === 1);
  }

  appendEvent(ctx: TenantContext, e: Omit<LifecycleEvent, 'seq' | 'tenantId'>): Promise<LifecycleEvent> {
    return Promise.resolve(
      this.tx(() => {
        const row = this.db
          .prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM lifecycle_events WHERE tenant_id = ? AND session_id = ?')
          .get(ctx.tenantId, e.sessionId);
        const seq = (row ? num(row, 'm') : 0) + 1;
        this.db
          .prepare(
            `INSERT INTO lifecycle_events (tenant_id, session_id, seq, type, from_status, to_status, reason, correlation_id, at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(ctx.tenantId, e.sessionId, seq, e.type, e.from ?? null, e.to ?? null, e.reason, e.correlationId, e.at);
        return { ...e, tenantId: ctx.tenantId, seq };
      }),
    );
  }

  listEvents(ctx: TenantContext, sessionId: string): Promise<LifecycleEvent[]> {
    const rows = this.db
      .prepare('SELECT * FROM lifecycle_events WHERE tenant_id = ? AND session_id = ? ORDER BY seq')
      .all(ctx.tenantId, sessionId);
    return Promise.resolve(
      rows.map((r) => ({
        sessionId: str(r, 'session_id'),
        tenantId: str(r, 'tenant_id'),
        seq: num(r, 'seq'),
        type: str(r, 'type'),
        from: optStr(r, 'from_status') as SessionStatus | undefined,
        to: optStr(r, 'to_status') as SessionStatus | undefined,
        reason: str(r, 'reason'),
        correlationId: str(r, 'correlation_id'),
        at: str(r, 'at'),
      })),
    );
  }

  appendScenarioEvent(ctx: TenantContext, e: StoredScenarioEvent): Promise<void> {
    try {
      this.db
        .prepare(
          `INSERT INTO scenario_events (tenant_id, session_id, seq, type, payload, records, state_hash, correlation_id, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(ctx.tenantId, e.sessionId, e.seq, e.type, e.payload, e.records, e.stateHash, e.correlationId, e.at);
      return Promise.resolve();
    } catch (err) {
      if (err instanceof Error && /UNIQUE|PRIMARY KEY/i.test(err.message)) {
        return Promise.reject(new SequenceConflictError(e.sessionId, e.seq));
      }
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  listScenarioEvents(ctx: TenantContext, sessionId: string): Promise<StoredScenarioEvent[]> {
    const rows = this.db
      .prepare('SELECT * FROM scenario_events WHERE tenant_id = ? AND session_id = ? ORDER BY seq')
      .all(ctx.tenantId, sessionId);
    return Promise.resolve(
      rows.map((r) => ({
        sessionId: str(r, 'session_id'),
        seq: num(r, 'seq'),
        type: str(r, 'type'),
        payload: str(r, 'payload'),
        records: str(r, 'records'),
        stateHash: str(r, 'state_hash'),
        correlationId: str(r, 'correlation_id'),
        at: str(r, 'at'),
      })),
    );
  }

  getOrCreateTrainee(ctx: TenantContext, input: { callerKey: string; newId: string; now: string }): Promise<TraineeRecord> {
    return Promise.resolve(
      this.tx(() => {
        this.db
          .prepare('INSERT OR IGNORE INTO trainees (tenant_id, id, caller_key, created_at) VALUES (?, ?, ?, ?)')
          .run(ctx.tenantId, input.newId, input.callerKey, input.now);
        const row = this.db.prepare('SELECT * FROM trainees WHERE tenant_id = ? AND caller_key = ?').get(ctx.tenantId, input.callerKey);
        if (!row) throw new Error('trainee insert failed');
        return { id: str(row, 'id'), tenantId: ctx.tenantId, callerKey: str(row, 'caller_key'), createdAt: str(row, 'created_at') };
      }),
    );
  }

  findTrainee(ctx: TenantContext, id: string): Promise<TraineeRecord | undefined> {
    const row = this.db.prepare('SELECT * FROM trainees WHERE tenant_id = ? AND id = ?').get(ctx.tenantId, id);
    return Promise.resolve(
      row ? { id: str(row, 'id'), tenantId: ctx.tenantId, callerKey: str(row, 'caller_key'), createdAt: str(row, 'created_at') } : undefined,
    );
  }

  listSessionsByTrainee(ctx: TenantContext, traineeId: string): Promise<SessionRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM sessions WHERE tenant_id = ? AND trainee_id = ? ORDER BY created_at, id')
      .all(ctx.tenantId, traineeId);
    return Promise.resolve(rows.map(toSession));
  }

  recordConsent(ctx: TenantContext, c: ConsentRecord): Promise<void> {
    this.db
      .prepare('INSERT INTO consents (tenant_id, session_id, kind, method, outcome, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ctx.tenantId, c.sessionId, c.kind, c.method, c.outcome, c.at);
    return Promise.resolve();
  }

  listConsents(ctx: TenantContext, sessionId: string): Promise<ConsentRecord[]> {
    const rows = this.db.prepare('SELECT * FROM consents WHERE tenant_id = ? AND session_id = ? ORDER BY rowid').all(ctx.tenantId, sessionId);
    return Promise.resolve(
      rows.map((r) => ({
        sessionId: str(r, 'session_id'),
        kind: 'transcript' as const,
        method: str(r, 'method') as ConsentRecord['method'],
        outcome: str(r, 'outcome') as ConsentRecord['outcome'],
        at: str(r, 'at'),
      })),
    );
  }

  appendTranscript(ctx: TenantContext, t: TranscriptTurn): Promise<void> {
    this.tx(() => {
      const row = this.db
        .prepare('SELECT COALESCE(MAX(idx), 0) AS m FROM transcript_turns WHERE tenant_id = ? AND session_id = ?')
        .get(ctx.tenantId, t.sessionId);
      this.db
        .prepare(
          `INSERT INTO transcript_turns (tenant_id, session_id, idx, turn_id, speaker, character_id, text, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(ctx.tenantId, t.sessionId, (row ? num(row, 'm') : 0) + 1, t.turnId, t.speaker, t.characterId ?? null, t.text, t.at);
    });
    return Promise.resolve();
  }

  listTranscript(ctx: TenantContext, sessionId: string): Promise<TranscriptTurn[]> {
    const rows = this.db
      .prepare('SELECT * FROM transcript_turns WHERE tenant_id = ? AND session_id = ? ORDER BY idx')
      .all(ctx.tenantId, sessionId);
    return Promise.resolve(rows.map(toTranscript));
  }

  saveSummary(ctx: TenantContext, s: SessionSummary): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO session_summaries (tenant_id, session_id, summary, at) VALUES (?, ?, ?, ?)
         ON CONFLICT (tenant_id, session_id) DO UPDATE SET summary = excluded.summary, at = excluded.at`,
      )
      .run(ctx.tenantId, s.sessionId, s.summary, s.at);
    return Promise.resolve();
  }

  getSummary(ctx: TenantContext, sessionId: string): Promise<SessionSummary | undefined> {
    const row = this.db.prepare('SELECT * FROM session_summaries WHERE tenant_id = ? AND session_id = ?').get(ctx.tenantId, sessionId);
    return Promise.resolve(row ? { sessionId, summary: str(row, 'summary'), at: str(row, 'at') } : undefined);
  }

  appendAudit(ctx: TenantContext, e: Omit<AuditEntry, 'seq'>): Promise<AuditEntry> {
    return Promise.resolve(
      this.tx(() => {
        // A per-tenant counter, so numbering never restarts after a purge deletes old entries.
        const row = this.db.prepare('SELECT last_seq FROM audit_seq WHERE tenant_id = ?').get(ctx.tenantId);
        const seq = (row ? num(row, 'last_seq') : 0) + 1;
        this.db
          .prepare('INSERT INTO audit_seq (tenant_id, last_seq) VALUES (?, ?) ON CONFLICT (tenant_id) DO UPDATE SET last_seq = excluded.last_seq')
          .run(ctx.tenantId, seq);
        this.db
          .prepare(
            `INSERT INTO audit_log (tenant_id, seq, actor, action, target, details, correlation_id, at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(ctx.tenantId, seq, e.actor, e.action, e.target, e.details, e.correlationId ?? null, e.at);
        return { ...e, seq };
      }),
    );
  }

  listAudit(ctx: TenantContext): Promise<AuditEntry[]> {
    const rows = this.db.prepare('SELECT * FROM audit_log WHERE tenant_id = ? ORDER BY seq').all(ctx.tenantId);
    return Promise.resolve(rows.map(toAudit));
  }

  purgeExpired(ctx: TenantContext, c: PurgeCutoffs): Promise<PurgeCounts> {
    return Promise.resolve(
      this.tx(() => {
        const t = this.db.prepare('DELETE FROM transcript_turns WHERE tenant_id = ? AND at < ?').run(ctx.tenantId, c.transcriptsBefore);
        const s = this.db.prepare('DELETE FROM session_summaries WHERE tenant_id = ? AND at < ?').run(ctx.tenantId, c.transcriptsBefore);
        const a = this.db.prepare('DELETE FROM audit_log WHERE tenant_id = ? AND at < ?').run(ctx.tenantId, c.auditBefore);
        const sc = this.db.prepare('DELETE FROM scores WHERE tenant_id = ? AND calculated_at < ?').run(ctx.tenantId, c.scoresBefore);
        return {
          transcriptTurns: Number(t.changes),
          summaries: Number(s.changes),
          auditEntries: Number(a.changes),
          scores: Number(sc.changes),
        };
      }),
    );
  }

  deleteTrainee(ctx: TenantContext, traineeId: string): Promise<TraineeDeletionCounts> {
    return Promise.resolve(
      this.tx(() => {
        const sub = 'SELECT id FROM sessions WHERE tenant_id = ? AND trainee_id = ?';
        const count = (table: string) => {
          const row = this.db
            .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ? AND session_id IN (${sub})`)
            .get(ctx.tenantId, ctx.tenantId, traineeId);
          return row ? num(row, 'n') : 0;
        };
        const counts = { transcriptTurns: count('transcript_turns'), consents: count('consents'), scores: count('scores') };
        for (const table of ['transcript_turns', 'consents', 'session_summaries', 'scenario_events', 'lifecycle_events', 'scores']) {
          this.db.prepare(`DELETE FROM ${table} WHERE tenant_id = ? AND session_id IN (${sub})`).run(ctx.tenantId, ctx.tenantId, traineeId);
        }
        const sessions = this.db.prepare('DELETE FROM sessions WHERE tenant_id = ? AND trainee_id = ?').run(ctx.tenantId, traineeId);
        this.db.prepare('DELETE FROM trainees WHERE tenant_id = ? AND id = ?').run(ctx.tenantId, traineeId);
        this.db.prepare('DELETE FROM trainee_pins WHERE tenant_id = ? AND trainee_id = ?').run(ctx.tenantId, traineeId);
        this.db
          .prepare("DELETE FROM cohort_members WHERE tenant_id = ? AND kind = 'trainee' AND member_id = ?")
          .run(ctx.tenantId, traineeId);
        this.db.prepare('UPDATE users SET trainee_id = NULL WHERE tenant_id = ? AND trainee_id = ?').run(ctx.tenantId, traineeId);
        return { sessions: Number(sessions.changes), ...counts };
      }),
    );
  }

  listSessions(ctx: TenantContext): Promise<SessionRecord[]> {
    const rows = this.db.prepare('SELECT * FROM sessions WHERE tenant_id = ? ORDER BY created_at DESC, id DESC').all(ctx.tenantId);
    return Promise.resolve(rows.map(toSession));
  }

  createUser(ctx: TenantContext, u: Omit<UserRecord, 'tenantId'>): Promise<UserRecord> {
    this.db
      .prepare('INSERT INTO users (tenant_id, id, role, label, trainee_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ctx.tenantId, u.id, u.role, u.label, u.traineeId ?? null, u.createdAt);
    return Promise.resolve({ ...u, tenantId: ctx.tenantId });
  }

  findUser(ctx: TenantContext, id: string): Promise<UserRecord | undefined> {
    const row = this.db.prepare('SELECT * FROM users WHERE tenant_id = ? AND id = ?').get(ctx.tenantId, id);
    return Promise.resolve(row ? toUser(row) : undefined);
  }

  listUsers(ctx: TenantContext): Promise<UserRecord[]> {
    return Promise.resolve(this.db.prepare('SELECT * FROM users WHERE tenant_id = ? ORDER BY created_at, id').all(ctx.tenantId).map(toUser));
  }

  setUserTrainee(ctx: TenantContext, userId: string, traineeId: string | undefined): Promise<boolean> {
    const r = this.db.prepare('UPDATE users SET trainee_id = ? WHERE tenant_id = ? AND id = ?').run(traineeId ?? null, ctx.tenantId, userId);
    return Promise.resolve(Number(r.changes) === 1);
  }

  createToken(ctx: TenantContext, t: Omit<TokenRecord, 'tenantId' | 'revokedAt'>): Promise<void> {
    this.db
      .prepare('INSERT INTO api_tokens (hash, id, tenant_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(t.hash, t.id, ctx.tenantId, t.userId, t.createdAt, t.expiresAt);
    return Promise.resolve();
  }

  findTokenByHash(hash: string): Promise<TokenRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM api_tokens WHERE hash = ?').get(hash);
    return Promise.resolve(
      r
        ? {
            id: str(r, 'id'),
            tenantId: str(r, 'tenant_id'),
            userId: str(r, 'user_id'),
            hash: str(r, 'hash'),
            createdAt: str(r, 'created_at'),
            expiresAt: str(r, 'expires_at'),
            revokedAt: optStr(r, 'revoked_at'),
          }
        : undefined,
    );
  }

  revokeToken(ctx: TenantContext, id: string, at: string): Promise<boolean> {
    const r = this.db
      .prepare('UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE tenant_id = ? AND id = ?')
      .run(at, ctx.tenantId, id);
    return Promise.resolve(Number(r.changes) > 0);
  }

  createCohort(ctx: TenantContext, c: CohortRecord): Promise<void> {
    this.db.prepare('INSERT INTO cohorts (tenant_id, id, name, created_at) VALUES (?, ?, ?, ?)').run(ctx.tenantId, c.id, c.name, c.createdAt);
    return Promise.resolve();
  }

  listCohorts(ctx: TenantContext): Promise<CohortRecord[]> {
    const rows = this.db.prepare('SELECT * FROM cohorts WHERE tenant_id = ? ORDER BY created_at, id').all(ctx.tenantId);
    return Promise.resolve(rows.map((r) => ({ id: str(r, 'id'), name: str(r, 'name'), createdAt: str(r, 'created_at') })));
  }

  addCohortMember(ctx: TenantContext, m: CohortMember): Promise<void> {
    const cohort = this.db.prepare('SELECT 1 AS x FROM cohorts WHERE tenant_id = ? AND id = ?').get(ctx.tenantId, m.cohortId);
    if (!cohort) return Promise.reject(new Error('unknown cohort'));
    this.db
      .prepare('INSERT OR IGNORE INTO cohort_members (tenant_id, cohort_id, kind, member_id) VALUES (?, ?, ?, ?)')
      .run(ctx.tenantId, m.cohortId, m.kind, m.memberId);
    return Promise.resolve();
  }

  listCohortMembers(ctx: TenantContext, cohortId: string): Promise<CohortMember[]> {
    const rows = this.db
      .prepare('SELECT * FROM cohort_members WHERE tenant_id = ? AND cohort_id = ? ORDER BY kind, member_id')
      .all(ctx.tenantId, cohortId);
    return Promise.resolve(
      rows.map((r) => ({ cohortId: str(r, 'cohort_id'), kind: str(r, 'kind') as CohortMember['kind'], memberId: str(r, 'member_id') })),
    );
  }

  traineeIdsForTrainer(ctx: TenantContext, trainerUserId: string): Promise<string[]> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT t.member_id AS id FROM cohort_members t
         JOIN cohort_members r ON r.tenant_id = t.tenant_id AND r.cohort_id = t.cohort_id
         WHERE t.tenant_id = ? AND t.kind = 'trainee' AND r.kind = 'trainer' AND r.member_id = ?
         ORDER BY t.member_id`,
      )
      .all(ctx.tenantId, trainerUserId);
    return Promise.resolve(rows.map((r) => str(r, 'id')));
  }

  appendScore(ctx: TenantContext, s: ScoreRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO scores (tenant_id, id, session_id, trainee_id, rubric_id, rubric_version, status, overall_percent, result,
           result_hash, reason, supersedes, correlation_id, calculated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ctx.tenantId,
        s.id,
        s.sessionId,
        s.traineeId ?? null,
        s.rubricId,
        s.rubricVersion,
        s.status,
        s.overallPercent ?? null,
        s.result,
        s.resultHash,
        s.reason,
        s.supersedes ?? null,
        s.correlationId,
        s.calculatedAt,
      );
    return Promise.resolve();
  }

  listScores(ctx: TenantContext, sessionId: string): Promise<ScoreRecord[]> {
    const rows = this.db.prepare('SELECT * FROM scores WHERE tenant_id = ? AND session_id = ? ORDER BY rowid').all(ctx.tenantId, sessionId);
    return Promise.resolve(rows.map(toScore));
  }

  listScoresByTrainee(ctx: TenantContext, traineeId: string): Promise<ScoreRecord[]> {
    const rows = this.db.prepare('SELECT * FROM scores WHERE tenant_id = ? AND trainee_id = ? ORDER BY rowid').all(ctx.tenantId, traineeId);
    return Promise.resolve(rows.map(toScore));
  }

  getScore(ctx: TenantContext, id: string): Promise<ScoreRecord | undefined> {
    const row = this.db.prepare('SELECT * FROM scores WHERE tenant_id = ? AND id = ?').get(ctx.tenantId, id);
    return Promise.resolve(row ? toScore(row) : undefined);
  }

  ping(): Promise<void> {
    try {
      this.db.prepare('SELECT 1').get();
      return Promise.resolve();
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
