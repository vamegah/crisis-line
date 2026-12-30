import type { Pool, PoolClient } from 'pg';
import type { SessionStatus } from '../simulation/lifecycle.js';
import { parseTenantSettings } from '../tenancy/settings.js';
import {
  DuplicatePinCodeError,
  SequenceConflictError,
  type AssignmentRecord,
  type AuditEntry,
  type CohortMember,
  type CohortRecord,
  type ConsentRecord,
  type ConsentStatus,
  type DraftRecord,
  type DraftUpdateResult,
  type LifecycleEvent,
  type NewSessionInput,
  type PhoneNumberRecord,
  type PurgeCounts,
  type PurgeCutoffs,
  type ScoreRecord,
  type SessionRecord,
  type SessionSetup,
  type SessionSummary,
  type Store,
  type StoredScenarioEvent,
  type TenantContext,
  type TenantRecord,
  type TenantSettings,
  type TokenRecord,
  type TraineeDeletionCounts,
  type TraineePinRecord,
  type TraineeRecord,
  type TranscriptTurn,
  type UserRecord,
} from './types.js';

/**
 * PostgreSQL store (G12, decision 0013), behind the same interface as SqliteStore.
 *
 * - Every query is parameterized and filtered by tenant_id from TenantContext.
 * - Row-level security is a second layer: each tenant operation runs in a transaction that
 *   sets `app.tenant_id`, and tenant tables carry a policy on it. The two lookups that
 *   establish a tenant (token hash, call) run in `system` scope, read-only by policy.
 *   Superusers and roles with BYPASSRLS ignore policies; `rlsEnforced()` reports that.
 * - JSON that is hashed or compared byte for byte (scores, scenario events, drafts) is stored
 *   as text; jsonb would reorder keys. Tenant settings use jsonb.
 */

type Row = Record<string, unknown>;
type Queryable = Pick<PoolClient, 'query'>;

const TENANT_TABLES = [
  'sessions',
  'lifecycle_events',
  'scenario_events',
  'trainees',
  'consents',
  'transcript_turns',
  'session_summaries',
  'audit_log',
  'audit_seq',
  'scores',
  'users',
  'api_tokens',
  'cohorts',
  'cohort_members',
  'trainee_pins',
  'assignments',
  'scenario_drafts',
] as const;

interface Migration {
  version: number;
  /** Row-level security DDL; skipped when the database does not support it (pg-mem). */
  rls?: true;
  sql: string;
}

/** Version 1 equals the SQLite schema at its version 7 (decision 0013). */
export const PG_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE sessions (
        tenant_id text NOT NULL, id text NOT NULL, call_sid text NOT NULL, correlation_id text NOT NULL,
        scenario_id text NOT NULL, scenario_version text NOT NULL, status text NOT NULL, relay_session_id text,
        connection_count integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
        ended_at timestamptz, end_reason text, trainee_id text, consent_status text NOT NULL DEFAULT 'pending',
        PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, call_sid)
      );
      CREATE INDEX sessions_by_trainee ON sessions (tenant_id, trainee_id);
      CREATE INDEX sessions_by_call_sid ON sessions (call_sid);
      CREATE TABLE lifecycle_events (
        tenant_id text NOT NULL, session_id text NOT NULL, seq integer NOT NULL, type text NOT NULL,
        from_status text, to_status text, reason text NOT NULL, correlation_id text NOT NULL, at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id, session_id, seq)
      );
      CREATE TABLE scenario_events (
        tenant_id text NOT NULL, session_id text NOT NULL, seq integer NOT NULL, type text NOT NULL,
        payload text NOT NULL, records text NOT NULL, state_hash text NOT NULL, correlation_id text NOT NULL,
        at timestamptz NOT NULL, PRIMARY KEY (tenant_id, session_id, seq)
      );
      CREATE TABLE trainees (
        tenant_id text NOT NULL, id text NOT NULL, caller_key text NOT NULL, created_at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, caller_key)
      );
      CREATE TABLE consents (
        ins serial PRIMARY KEY, tenant_id text NOT NULL, session_id text NOT NULL, kind text NOT NULL,
        method text NOT NULL, outcome text NOT NULL, at timestamptz NOT NULL
      );
      CREATE INDEX consents_by_session ON consents (tenant_id, session_id);
      CREATE TABLE transcript_turns (
        tenant_id text NOT NULL, session_id text NOT NULL, idx integer NOT NULL, turn_id text NOT NULL,
        speaker text NOT NULL, character_id text, text text NOT NULL, at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id, session_id, idx)
      );
      CREATE INDEX transcript_by_time ON transcript_turns (tenant_id, at);
      CREATE TABLE session_summaries (
        tenant_id text NOT NULL, session_id text NOT NULL, summary text NOT NULL, at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id, session_id)
      );
      CREATE TABLE audit_log (
        tenant_id text NOT NULL, seq integer NOT NULL, actor text NOT NULL, action text NOT NULL, target text NOT NULL,
        details text NOT NULL, correlation_id text, at timestamptz NOT NULL, PRIMARY KEY (tenant_id, seq)
      );
      CREATE TABLE audit_seq (tenant_id text PRIMARY KEY, last_seq integer NOT NULL);
      CREATE TABLE scores (
        ins serial, tenant_id text NOT NULL, id text NOT NULL, session_id text NOT NULL, trainee_id text,
        rubric_id text NOT NULL, rubric_version text NOT NULL, status text NOT NULL, overall_percent double precision,
        result text NOT NULL, result_hash text NOT NULL, reason text NOT NULL, supersedes text,
        correlation_id text NOT NULL, calculated_at timestamptz NOT NULL, PRIMARY KEY (tenant_id, id)
      );
      CREATE INDEX scores_by_session ON scores (tenant_id, session_id);
      CREATE INDEX scores_by_trainee ON scores (tenant_id, trainee_id);
      CREATE TABLE users (
        tenant_id text NOT NULL, id text NOT NULL, role text NOT NULL, label text NOT NULL, trainee_id text,
        created_at timestamptz NOT NULL, PRIMARY KEY (tenant_id, id)
      );
      CREATE TABLE api_tokens (
        hash text PRIMARY KEY, id text NOT NULL, tenant_id text NOT NULL, user_id text NOT NULL,
        created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz
      );
      CREATE INDEX api_tokens_by_id ON api_tokens (tenant_id, id);
      CREATE TABLE cohorts (
        tenant_id text NOT NULL, id text NOT NULL, name text NOT NULL, created_at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE TABLE cohort_members (
        tenant_id text NOT NULL, cohort_id text NOT NULL, kind text NOT NULL, member_id text NOT NULL,
        PRIMARY KEY (tenant_id, cohort_id, kind, member_id)
      );
      CREATE TABLE trainee_pins (
        tenant_id text NOT NULL, trainee_id text NOT NULL, code text NOT NULL, hash text NOT NULL, salt text NOT NULL,
        params text NOT NULL, created_at timestamptz NOT NULL, PRIMARY KEY (tenant_id, trainee_id), UNIQUE (tenant_id, code)
      );
      CREATE TABLE assignments (
        tenant_id text NOT NULL, id text NOT NULL, cohort_id text NOT NULL, scenario_id text NOT NULL,
        scenario_version text NOT NULL, due_at timestamptz NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, cohort_id, scenario_id, scenario_version, due_at)
      );
      CREATE TABLE tenants (
        id text PRIMARY KEY, name text NOT NULL, settings jsonb NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
      );
      CREATE TABLE phone_numbers (number text PRIMARY KEY, tenant_id text NOT NULL, created_at timestamptz NOT NULL);
      CREATE INDEX phone_numbers_by_tenant ON phone_numbers (tenant_id);
      CREATE TABLE scenario_drafts (
        tenant_id text NOT NULL, id text NOT NULL, scenario_id text NOT NULL, scenario_version text NOT NULL,
        content text NOT NULL, revision integer NOT NULL, status text NOT NULL, created_by text NOT NULL,
        updated_by text NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, exported_at timestamptz,
        PRIMARY KEY (tenant_id, id)
      );
    `,
  },
  {
    // Row-level security on every tenant table (decision 0013). FORCE applies it to the table
    // owner too. Reads in `system` scope only establish a tenant; writes need the tenant.
    version: 2,
    rls: true,
    sql: TENANT_TABLES.map(
      (t) => `
      ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;
      ALTER TABLE ${t} FORCE ROW LEVEL SECURITY;
      CREATE POLICY tenant_isolation ON ${t}
        USING (tenant_id = current_setting('app.tenant_id', true) OR current_setting('app.scope', true) = 'system')
        WITH CHECK (tenant_id = current_setting('app.tenant_id', true));`,
    ).join('\n'),
  },
];

const UNIQUE_VIOLATION = '23505';
const isUnique = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === UNIQUE_VIOLATION;

function str(r: Row, k: string): string {
  const v = r[k];
  if (typeof v === 'string') return v;
  throw new Error(`column ${k} is not text`);
}
function optStr(r: Row, k: string): string | undefined {
  const v = r[k];
  return typeof v === 'string' ? v : undefined;
}
function int(r: Row, k: string): number {
  const v = r[k];
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return Number(v);
  throw new Error(`column ${k} is not a number`);
}
/** Timestamps come back as Date; the store interface uses ISO strings. */
function ts(r: Row, k: string): string {
  const v = r[k];
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string') return new Date(v).toISOString();
  throw new Error(`column ${k} is not a timestamp`);
}
function optTs(r: Row, k: string): string | undefined {
  return r[k] === null || r[k] === undefined ? undefined : ts(r, k);
}

function toSession(r: Row): SessionRecord {
  return {
    id: str(r, 'id'),
    tenantId: str(r, 'tenant_id'),
    callSid: str(r, 'call_sid'),
    correlationId: str(r, 'correlation_id'),
    scenarioId: str(r, 'scenario_id'),
    scenarioVersion: str(r, 'scenario_version'),
    status: str(r, 'status') as SessionStatus,
    relaySessionId: optStr(r, 'relay_session_id'),
    connectionCount: int(r, 'connection_count'),
    createdAt: ts(r, 'created_at'),
    updatedAt: ts(r, 'updated_at'),
    endedAt: optTs(r, 'ended_at'),
    endReason: optStr(r, 'end_reason'),
    traineeId: optStr(r, 'trainee_id'),
    consentStatus: str(r, 'consent_status') as ConsentStatus,
  };
}
const toTrainee = (r: Row): TraineeRecord => ({ id: str(r, 'id'), tenantId: str(r, 'tenant_id'), callerKey: str(r, 'caller_key'), createdAt: ts(r, 'created_at') });
const toUser = (r: Row): UserRecord => ({
  id: str(r, 'id'),
  tenantId: str(r, 'tenant_id'),
  role: str(r, 'role') as UserRecord['role'],
  label: str(r, 'label'),
  traineeId: optStr(r, 'trainee_id'),
  createdAt: ts(r, 'created_at'),
});
const toScore = (r: Row): ScoreRecord => ({
  id: str(r, 'id'),
  sessionId: str(r, 'session_id'),
  traineeId: optStr(r, 'trainee_id'),
  rubricId: str(r, 'rubric_id'),
  rubricVersion: str(r, 'rubric_version'),
  status: str(r, 'status') as ScoreRecord['status'],
  overallPercent: typeof r.overall_percent === 'number' ? r.overall_percent : undefined,
  result: str(r, 'result'),
  resultHash: str(r, 'result_hash'),
  reason: str(r, 'reason') as ScoreRecord['reason'],
  supersedes: optStr(r, 'supersedes'),
  correlationId: str(r, 'correlation_id'),
  calculatedAt: ts(r, 'calculated_at'),
});
const toAudit = (r: Row): AuditEntry => ({
  seq: int(r, 'seq'),
  actor: str(r, 'actor'),
  action: str(r, 'action'),
  target: str(r, 'target'),
  details: str(r, 'details'),
  correlationId: optStr(r, 'correlation_id'),
  at: ts(r, 'at'),
});
const toAssignment = (r: Row): AssignmentRecord => ({
  id: str(r, 'id'),
  cohortId: str(r, 'cohort_id'),
  scenarioId: str(r, 'scenario_id'),
  scenarioVersion: str(r, 'scenario_version'),
  dueAt: ts(r, 'due_at'),
  createdBy: str(r, 'created_by'),
  createdAt: ts(r, 'created_at'),
});
const toDraft = (r: Row): DraftRecord => ({
  id: str(r, 'id'),
  scenarioId: str(r, 'scenario_id'),
  scenarioVersion: str(r, 'scenario_version'),
  content: str(r, 'content'),
  revision: int(r, 'revision'),
  status: str(r, 'status') as DraftRecord['status'],
  createdBy: str(r, 'created_by'),
  updatedBy: str(r, 'updated_by'),
  createdAt: ts(r, 'created_at'),
  updatedAt: ts(r, 'updated_at'),
  exportedAt: optTs(r, 'exported_at'),
});
const toTenant = (r: Row): TenantRecord => ({
  id: str(r, 'id'),
  name: str(r, 'name'),
  settings: parseTenantSettings(typeof r.settings === 'string' ? JSON.parse(r.settings) : r.settings),
  createdAt: ts(r, 'created_at'),
  updatedAt: ts(r, 'updated_at'),
});
const toPin = (r: Row): TraineePinRecord => ({
  traineeId: str(r, 'trainee_id'),
  code: str(r, 'code'),
  hash: str(r, 'hash'),
  salt: str(r, 'salt'),
  params: str(r, 'params'),
  createdAt: ts(r, 'created_at'),
});

export interface PostgresStoreOptions {
  pool: Pool;
  /** False only for databases without row-level security (pg-mem in tests). Default true. */
  rowLevelSecurity?: boolean;
}

export class PostgresStore implements Store {
  private constructor(
    private readonly pool: Pool,
    private readonly rls: boolean,
  ) {}

  /** Connects, applies pending migrations, and returns the store. */
  static async open(opts: PostgresStoreOptions): Promise<PostgresStore> {
    const store = new PostgresStore(opts.pool, opts.rowLevelSecurity ?? true);
    await store.migrate();
    return store;
  }

  private async migrate(): Promise<void> {
    await this.pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL)');
    const applied = new Set((await this.pool.query<Row>('SELECT version FROM schema_migrations')).rows.map((r) => int(r, 'version')));
    for (const m of PG_MIGRATIONS) {
      if (applied.has(m.version) || (m.rls === true && !this.rls)) continue;
      await this.inTx(null, async (c) => {
        await c.query(m.sql);
        await c.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [m.version, new Date().toISOString()]);
      });
    }
  }

  async schemaVersions(): Promise<number[]> {
    return (await this.pool.query<Row>('SELECT version FROM schema_migrations ORDER BY version')).rows.map((r) => int(r, 'version'));
  }

  /**
   * True when policies apply to the connected role, false when it is a superuser or has
   * BYPASSRLS (or row-level security is off), undefined when the database cannot tell.
   */
  async rlsEnforced(): Promise<boolean | undefined> {
    if (!this.rls) return false;
    try {
      const r = (await this.pool.query<Row>('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user')).rows[0];
      return r ? r.rolsuper !== true && r.rolbypassrls !== true : undefined;
    } catch {
      return undefined;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /**
   * Runs `fn` in a transaction. `scope` is a tenant (sets app.tenant_id), 'system' (read-only
   * cross-tenant lookups) or null (tables without tenant rows, migrations).
   */
  private async inTx<T>(scope: TenantContext | 'system' | null, fn: (c: Queryable) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (this.rls && scope !== null) {
        if (scope === 'system') await c.query("SELECT set_config('app.scope', 'system', true)");
        else await c.query("SELECT set_config('app.tenant_id', $1, true)", [scope.tenantId]);
      }
      const result = await fn(c);
      await c.query('COMMIT');
      return result;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  private async rows(ctx: TenantContext, sql: string, params: unknown[]): Promise<Row[]> {
    return this.inTx(ctx, async (c) => (await c.query<Row>(sql, params)).rows);
  }

  private async one(ctx: TenantContext, sql: string, params: unknown[]): Promise<Row | undefined> {
    return (await this.rows(ctx, sql, params))[0];
  }

  private async changed(ctx: TenantContext, sql: string, params: unknown[]): Promise<number> {
    return this.inTx(ctx, async (c) => (await c.query(sql, params)).rowCount ?? 0);
  }

  /**
   * Retries a transaction that lost a race on a generated sequence number. Each round at
   * least one writer wins, so 10 attempts cover 10 concurrent writers to one session.
   */
  private async retryUnique<T>(fn: () => Promise<T>, attempts = 10): Promise<T> {
    for (let i = 1; ; i++) {
      try {
        return await fn();
      } catch (err) {
        if (!isUnique(err) || i >= attempts) throw err;
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5 * i)));
      }
    }
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  // --- sessions ---

  getOrCreateByCallSid(ctx: TenantContext, input: NewSessionInput): Promise<{ session: SessionRecord; created: boolean }> {
    return this.inTx(ctx, async (c) => {
      const ins = await c.query(
        `INSERT INTO sessions (tenant_id, id, call_sid, correlation_id, scenario_id, scenario_version, status, connection_count,
           created_at, updated_at, trainee_id, consent_status)
         VALUES ($1, $2, $3, $4, $5, $6, 'CREATED', 0, $7, $7, $8, 'pending') ON CONFLICT DO NOTHING`,
        [ctx.tenantId, input.newId, input.callSid, input.correlationId, input.scenarioId, input.scenarioVersion, input.now, input.traineeId ?? null],
      );
      const row = (await c.query<Row>('SELECT * FROM sessions WHERE tenant_id = $1 AND call_sid = $2', [ctx.tenantId, input.callSid])).rows[0];
      if (!row) throw new Error('session insert failed');
      return { session: toSession(row), created: (ins.rowCount ?? 0) === 1 };
    });
  }

  async findByCallSid(ctx: TenantContext, callSid: string): Promise<SessionRecord | undefined> {
    const r = await this.one(ctx, 'SELECT * FROM sessions WHERE tenant_id = $1 AND call_sid = $2', [ctx.tenantId, callSid]);
    return r ? toSession(r) : undefined;
  }

  async findById(ctx: TenantContext, id: string): Promise<SessionRecord | undefined> {
    const r = await this.one(ctx, 'SELECT * FROM sessions WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, id]);
    return r ? toSession(r) : undefined;
  }

  async save(ctx: TenantContext, s: SessionRecord): Promise<void> {
    if (s.tenantId !== ctx.tenantId) throw new Error('tenant mismatch on save');
    const n = await this.changed(
      ctx,
      `UPDATE sessions SET status = $1, relay_session_id = $2, connection_count = $3, updated_at = $4, ended_at = $5, end_reason = $6,
         consent_status = $7 WHERE tenant_id = $8 AND id = $9`,
      [s.status, s.relaySessionId ?? null, s.connectionCount, s.updatedAt, s.endedAt ?? null, s.endReason ?? null, s.consentStatus, ctx.tenantId, s.id],
    );
    if (n !== 1) throw new Error('unknown session');
  }

  async updateSessionSetup(ctx: TenantContext, sessionId: string, setup: SessionSetup): Promise<SessionRecord | undefined> {
    const r = await this.one(
      ctx,
      `UPDATE sessions SET scenario_id = $1, scenario_version = $2, trainee_id = COALESCE($3, trainee_id)
       WHERE tenant_id = $4 AND id = $5 AND status = 'CREATED' RETURNING *`,
      [setup.scenarioId, setup.scenarioVersion, setup.traineeId ?? null, ctx.tenantId, sessionId],
    );
    return r ? toSession(r) : undefined;
  }

  appendEvent(ctx: TenantContext, e: Omit<LifecycleEvent, 'seq' | 'tenantId'>): Promise<LifecycleEvent> {
    return this.retryUnique(() =>
      this.inTx(ctx, async (c) => {
        const m = (await c.query<Row>('SELECT COALESCE(MAX(seq), 0) AS m FROM lifecycle_events WHERE tenant_id = $1 AND session_id = $2', [ctx.tenantId, e.sessionId])).rows[0];
        const seq = (m ? int(m, 'm') : 0) + 1;
        await c.query(
          `INSERT INTO lifecycle_events (tenant_id, session_id, seq, type, from_status, to_status, reason, correlation_id, at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [ctx.tenantId, e.sessionId, seq, e.type, e.from ?? null, e.to ?? null, e.reason, e.correlationId, e.at],
        );
        return { ...e, tenantId: ctx.tenantId, seq };
      }),
    );
  }

  async listEvents(ctx: TenantContext, sessionId: string): Promise<LifecycleEvent[]> {
    const rows = await this.rows(ctx, 'SELECT * FROM lifecycle_events WHERE tenant_id = $1 AND session_id = $2 ORDER BY seq', [ctx.tenantId, sessionId]);
    return rows.map((r) => ({
      sessionId: str(r, 'session_id'),
      tenantId: str(r, 'tenant_id'),
      seq: int(r, 'seq'),
      type: str(r, 'type'),
      from: optStr(r, 'from_status') as SessionStatus | undefined,
      to: optStr(r, 'to_status') as SessionStatus | undefined,
      reason: str(r, 'reason'),
      correlationId: str(r, 'correlation_id'),
      at: ts(r, 'at'),
    }));
  }

  async listSessions(ctx: TenantContext): Promise<SessionRecord[]> {
    return (await this.rows(ctx, 'SELECT * FROM sessions WHERE tenant_id = $1 ORDER BY created_at DESC, id DESC', [ctx.tenantId])).map(toSession);
  }

  // --- scenario events ---

  async appendScenarioEvent(ctx: TenantContext, e: StoredScenarioEvent): Promise<void> {
    try {
      await this.changed(
        ctx,
        `INSERT INTO scenario_events (tenant_id, session_id, seq, type, payload, records, state_hash, correlation_id, at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [ctx.tenantId, e.sessionId, e.seq, e.type, e.payload, e.records, e.stateHash, e.correlationId, e.at],
      );
    } catch (err) {
      if (isUnique(err)) throw new SequenceConflictError(e.sessionId, e.seq);
      throw err;
    }
  }

  async listScenarioEvents(ctx: TenantContext, sessionId: string): Promise<StoredScenarioEvent[]> {
    const rows = await this.rows(ctx, 'SELECT * FROM scenario_events WHERE tenant_id = $1 AND session_id = $2 ORDER BY seq', [ctx.tenantId, sessionId]);
    return rows.map((r) => ({
      sessionId: str(r, 'session_id'),
      seq: int(r, 'seq'),
      type: str(r, 'type'),
      payload: str(r, 'payload'),
      records: str(r, 'records'),
      stateHash: str(r, 'state_hash'),
      correlationId: str(r, 'correlation_id'),
      at: ts(r, 'at'),
    }));
  }

  // --- trainees, consent, transcripts, audit ---

  getOrCreateTrainee(ctx: TenantContext, input: { callerKey: string; newId: string; now: string }): Promise<TraineeRecord> {
    return this.inTx(ctx, async (c) => {
      await c.query('INSERT INTO trainees (tenant_id, id, caller_key, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [
        ctx.tenantId,
        input.newId,
        input.callerKey,
        input.now,
      ]);
      const r = (await c.query<Row>('SELECT * FROM trainees WHERE tenant_id = $1 AND caller_key = $2', [ctx.tenantId, input.callerKey])).rows[0];
      if (!r) throw new Error('trainee insert failed');
      return toTrainee(r);
    });
  }

  async findTrainee(ctx: TenantContext, id: string): Promise<TraineeRecord | undefined> {
    const r = await this.one(ctx, 'SELECT * FROM trainees WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, id]);
    return r ? toTrainee(r) : undefined;
  }

  async listSessionsByTrainee(ctx: TenantContext, traineeId: string): Promise<SessionRecord[]> {
    return (await this.rows(ctx, 'SELECT * FROM sessions WHERE tenant_id = $1 AND trainee_id = $2 ORDER BY created_at, id', [ctx.tenantId, traineeId])).map(toSession);
  }

  async recordConsent(ctx: TenantContext, c: ConsentRecord): Promise<void> {
    await this.changed(ctx, 'INSERT INTO consents (tenant_id, session_id, kind, method, outcome, at) VALUES ($1, $2, $3, $4, $5, $6)', [
      ctx.tenantId,
      c.sessionId,
      c.kind,
      c.method,
      c.outcome,
      c.at,
    ]);
  }

  async listConsents(ctx: TenantContext, sessionId: string): Promise<ConsentRecord[]> {
    const rows = await this.rows(ctx, 'SELECT * FROM consents WHERE tenant_id = $1 AND session_id = $2 ORDER BY ins', [ctx.tenantId, sessionId]);
    return rows.map((r) => ({
      sessionId: str(r, 'session_id'),
      kind: 'transcript' as const,
      method: str(r, 'method') as ConsentRecord['method'],
      outcome: str(r, 'outcome') as ConsentRecord['outcome'],
      at: ts(r, 'at'),
    }));
  }

  async appendTranscript(ctx: TenantContext, t: TranscriptTurn): Promise<void> {
    await this.retryUnique(() =>
      this.inTx(ctx, async (c) => {
        const m = (await c.query<Row>('SELECT COALESCE(MAX(idx), 0) AS m FROM transcript_turns WHERE tenant_id = $1 AND session_id = $2', [ctx.tenantId, t.sessionId])).rows[0];
        await c.query(
          `INSERT INTO transcript_turns (tenant_id, session_id, idx, turn_id, speaker, character_id, text, at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [ctx.tenantId, t.sessionId, (m ? int(m, 'm') : 0) + 1, t.turnId, t.speaker, t.characterId ?? null, t.text, t.at],
        );
      }),
    );
  }

  async listTranscript(ctx: TenantContext, sessionId: string): Promise<TranscriptTurn[]> {
    const rows = await this.rows(ctx, 'SELECT * FROM transcript_turns WHERE tenant_id = $1 AND session_id = $2 ORDER BY idx', [ctx.tenantId, sessionId]);
    return rows.map((r) => ({
      sessionId: str(r, 'session_id'),
      turnId: str(r, 'turn_id'),
      speaker: str(r, 'speaker') as TranscriptTurn['speaker'],
      characterId: optStr(r, 'character_id'),
      text: str(r, 'text'),
      at: ts(r, 'at'),
    }));
  }

  async saveSummary(ctx: TenantContext, s: SessionSummary): Promise<void> {
    await this.changed(
      ctx,
      `INSERT INTO session_summaries (tenant_id, session_id, summary, at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, session_id) DO UPDATE SET summary = EXCLUDED.summary, at = EXCLUDED.at`,
      [ctx.tenantId, s.sessionId, s.summary, s.at],
    );
  }

  async getSummary(ctx: TenantContext, sessionId: string): Promise<SessionSummary | undefined> {
    const r = await this.one(ctx, 'SELECT * FROM session_summaries WHERE tenant_id = $1 AND session_id = $2', [ctx.tenantId, sessionId]);
    return r ? { sessionId, summary: str(r, 'summary'), at: ts(r, 'at') } : undefined;
  }

  appendAudit(ctx: TenantContext, e: Omit<AuditEntry, 'seq'>): Promise<AuditEntry> {
    return this.inTx(ctx, async (c) => {
      // The upsert locks the tenant's counter row, so concurrent writers get distinct numbers.
      const r = (
        await c.query<Row>(
          `INSERT INTO audit_seq (tenant_id, last_seq) VALUES ($1, 1)
           ON CONFLICT (tenant_id) DO UPDATE SET last_seq = audit_seq.last_seq + 1 RETURNING last_seq`,
          [ctx.tenantId],
        )
      ).rows[0];
      if (!r) throw new Error('audit sequence failed');
      const seq = int(r, 'last_seq');
      await c.query(
        `INSERT INTO audit_log (tenant_id, seq, actor, action, target, details, correlation_id, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [ctx.tenantId, seq, e.actor, e.action, e.target, e.details, e.correlationId ?? null, e.at],
      );
      return { ...e, seq };
    });
  }

  async listAudit(ctx: TenantContext): Promise<AuditEntry[]> {
    return (await this.rows(ctx, 'SELECT * FROM audit_log WHERE tenant_id = $1 ORDER BY seq', [ctx.tenantId])).map(toAudit);
  }

  purgeExpired(ctx: TenantContext, cut: PurgeCutoffs): Promise<PurgeCounts> {
    return this.inTx(ctx, async (c) => {
      const del = async (sql: string, before: string) => (await c.query(sql, [ctx.tenantId, before])).rowCount ?? 0;
      return {
        transcriptTurns: await del('DELETE FROM transcript_turns WHERE tenant_id = $1 AND at < $2', cut.transcriptsBefore),
        summaries: await del('DELETE FROM session_summaries WHERE tenant_id = $1 AND at < $2', cut.transcriptsBefore),
        auditEntries: await del('DELETE FROM audit_log WHERE tenant_id = $1 AND at < $2', cut.auditBefore),
        scores: await del('DELETE FROM scores WHERE tenant_id = $1 AND calculated_at < $2', cut.scoresBefore),
      };
    });
  }

  deleteTrainee(ctx: TenantContext, traineeId: string): Promise<TraineeDeletionCounts> {
    return this.inTx(ctx, async (c) => {
      const sub = 'SELECT id FROM sessions WHERE tenant_id = $1 AND trainee_id = $2';
      const p = [ctx.tenantId, traineeId];
      const count = async (table: string) => {
        const r = (await c.query<Row>(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = $1 AND session_id IN (${sub})`, p)).rows[0];
        return r ? int(r, 'n') : 0;
      };
      const counts = { transcriptTurns: await count('transcript_turns'), consents: await count('consents'), scores: await count('scores') };
      for (const table of ['transcript_turns', 'consents', 'session_summaries', 'scenario_events', 'lifecycle_events', 'scores']) {
        await c.query(`DELETE FROM ${table} WHERE tenant_id = $1 AND session_id IN (${sub})`, p);
      }
      const sessions = (await c.query('DELETE FROM sessions WHERE tenant_id = $1 AND trainee_id = $2', p)).rowCount ?? 0;
      await c.query('DELETE FROM trainees WHERE tenant_id = $1 AND id = $2', p);
      await c.query('DELETE FROM trainee_pins WHERE tenant_id = $1 AND trainee_id = $2', p);
      await c.query("DELETE FROM cohort_members WHERE tenant_id = $1 AND kind = 'trainee' AND member_id = $2", p);
      await c.query('UPDATE users SET trainee_id = NULL WHERE tenant_id = $1 AND trainee_id = $2', p);
      return { sessions, ...counts };
    });
  }

  // --- scores ---

  async appendScore(ctx: TenantContext, s: ScoreRecord): Promise<void> {
    await this.changed(
      ctx,
      `INSERT INTO scores (tenant_id, id, session_id, trainee_id, rubric_id, rubric_version, status, overall_percent, result,
         result_hash, reason, supersedes, correlation_id, calculated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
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
      ],
    );
  }

  async listScores(ctx: TenantContext, sessionId: string): Promise<ScoreRecord[]> {
    return (await this.rows(ctx, 'SELECT * FROM scores WHERE tenant_id = $1 AND session_id = $2 ORDER BY ins', [ctx.tenantId, sessionId])).map(toScore);
  }

  async listScoresByTrainee(ctx: TenantContext, traineeId: string): Promise<ScoreRecord[]> {
    return (await this.rows(ctx, 'SELECT * FROM scores WHERE tenant_id = $1 AND trainee_id = $2 ORDER BY ins', [ctx.tenantId, traineeId])).map(toScore);
  }

  async getScore(ctx: TenantContext, id: string): Promise<ScoreRecord | undefined> {
    const r = await this.one(ctx, 'SELECT * FROM scores WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, id]);
    return r ? toScore(r) : undefined;
  }

  // --- users, tokens, cohorts ---

  async createUser(ctx: TenantContext, u: Omit<UserRecord, 'tenantId'>): Promise<UserRecord> {
    await this.changed(ctx, 'INSERT INTO users (tenant_id, id, role, label, trainee_id, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [
      ctx.tenantId,
      u.id,
      u.role,
      u.label,
      u.traineeId ?? null,
      u.createdAt,
    ]);
    return { ...u, tenantId: ctx.tenantId };
  }

  async findUser(ctx: TenantContext, id: string): Promise<UserRecord | undefined> {
    const r = await this.one(ctx, 'SELECT * FROM users WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, id]);
    return r ? toUser(r) : undefined;
  }

  async listUsers(ctx: TenantContext): Promise<UserRecord[]> {
    return (await this.rows(ctx, 'SELECT * FROM users WHERE tenant_id = $1 ORDER BY created_at, id', [ctx.tenantId])).map(toUser);
  }

  async setUserTrainee(ctx: TenantContext, userId: string, traineeId: string | undefined): Promise<boolean> {
    return (await this.changed(ctx, 'UPDATE users SET trainee_id = $1 WHERE tenant_id = $2 AND id = $3', [traineeId ?? null, ctx.tenantId, userId])) === 1;
  }

  async createToken(ctx: TenantContext, t: Omit<TokenRecord, 'tenantId' | 'revokedAt'>): Promise<void> {
    await this.changed(ctx, 'INSERT INTO api_tokens (hash, id, tenant_id, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)', [
      t.hash,
      t.id,
      ctx.tenantId,
      t.userId,
      t.createdAt,
      t.expiresAt,
    ]);
  }

  /** The token establishes the tenant, so this read runs in system scope (AC9.5). */
  async findTokenByHash(hash: string): Promise<TokenRecord | undefined> {
    const r = await this.inTx('system', async (c) => (await c.query<Row>('SELECT * FROM api_tokens WHERE hash = $1', [hash])).rows[0]);
    return r
      ? {
          id: str(r, 'id'),
          tenantId: str(r, 'tenant_id'),
          userId: str(r, 'user_id'),
          hash: str(r, 'hash'),
          createdAt: ts(r, 'created_at'),
          expiresAt: ts(r, 'expires_at'),
          revokedAt: optTs(r, 'revoked_at'),
        }
      : undefined;
  }

  async revokeToken(ctx: TenantContext, id: string, at: string): Promise<boolean> {
    return (await this.changed(ctx, 'UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, $1) WHERE tenant_id = $2 AND id = $3', [at, ctx.tenantId, id])) > 0;
  }

  async createCohort(ctx: TenantContext, c: CohortRecord): Promise<void> {
    await this.changed(ctx, 'INSERT INTO cohorts (tenant_id, id, name, created_at) VALUES ($1, $2, $3, $4)', [ctx.tenantId, c.id, c.name, c.createdAt]);
  }

  async listCohorts(ctx: TenantContext): Promise<CohortRecord[]> {
    const rows = await this.rows(ctx, 'SELECT * FROM cohorts WHERE tenant_id = $1 ORDER BY created_at, id', [ctx.tenantId]);
    return rows.map((r) => ({ id: str(r, 'id'), name: str(r, 'name'), createdAt: ts(r, 'created_at') }));
  }

  addCohortMember(ctx: TenantContext, m: CohortMember): Promise<void> {
    return this.inTx(ctx, async (c) => {
      const cohort = (await c.query('SELECT 1 FROM cohorts WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, m.cohortId])).rowCount ?? 0;
      if (cohort === 0) throw new Error('unknown cohort');
      await c.query('INSERT INTO cohort_members (tenant_id, cohort_id, kind, member_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [
        ctx.tenantId,
        m.cohortId,
        m.kind,
        m.memberId,
      ]);
    });
  }

  async listCohortMembers(ctx: TenantContext, cohortId: string): Promise<CohortMember[]> {
    const rows = await this.rows(ctx, 'SELECT * FROM cohort_members WHERE tenant_id = $1 AND cohort_id = $2 ORDER BY kind, member_id', [ctx.tenantId, cohortId]);
    return rows.map((r) => ({ cohortId: str(r, 'cohort_id'), kind: str(r, 'kind') as CohortMember['kind'], memberId: str(r, 'member_id') }));
  }

  async traineeIdsForTrainer(ctx: TenantContext, trainerUserId: string): Promise<string[]> {
    const rows = await this.rows(
      ctx,
      `SELECT DISTINCT t.member_id AS id FROM cohort_members t
       JOIN cohort_members r ON r.tenant_id = t.tenant_id AND r.cohort_id = t.cohort_id
       WHERE t.tenant_id = $1 AND t.kind = 'trainee' AND r.kind = 'trainer' AND r.member_id = $2 ORDER BY t.member_id`,
      [ctx.tenantId, trainerUserId],
    );
    return rows.map((r) => str(r, 'id'));
  }

  // --- PINs and assignments ---

  async setTraineePin(ctx: TenantContext, p: TraineePinRecord): Promise<void> {
    try {
      await this.changed(
        ctx,
        `INSERT INTO trainee_pins (tenant_id, trainee_id, code, hash, salt, params, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, trainee_id) DO UPDATE SET code = EXCLUDED.code, hash = EXCLUDED.hash, salt = EXCLUDED.salt,
           params = EXCLUDED.params, created_at = EXCLUDED.created_at`,
        [ctx.tenantId, p.traineeId, p.code, p.hash, p.salt, p.params, p.createdAt],
      );
    } catch (err) {
      if (isUnique(err)) throw new DuplicatePinCodeError();
      throw err;
    }
  }

  async findPinByCode(ctx: TenantContext, code: string): Promise<TraineePinRecord | undefined> {
    const r = await this.one(ctx, 'SELECT * FROM trainee_pins WHERE tenant_id = $1 AND code = $2', [ctx.tenantId, code]);
    return r ? toPin(r) : undefined;
  }

  async deleteTraineePin(ctx: TenantContext, traineeId: string): Promise<boolean> {
    return (await this.changed(ctx, 'DELETE FROM trainee_pins WHERE tenant_id = $1 AND trainee_id = $2', [ctx.tenantId, traineeId])) > 0;
  }

  createAssignment(ctx: TenantContext, a: AssignmentRecord): Promise<{ assignment: AssignmentRecord; created: boolean }> {
    return this.inTx(ctx, async (c) => {
      const ins = await c.query(
        `INSERT INTO assignments (tenant_id, id, cohort_id, scenario_id, scenario_version, due_at, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
        [ctx.tenantId, a.id, a.cohortId, a.scenarioId, a.scenarioVersion, a.dueAt, a.createdBy, a.createdAt],
      );
      const row = (
        await c.query<Row>('SELECT * FROM assignments WHERE tenant_id = $1 AND cohort_id = $2 AND scenario_id = $3 AND scenario_version = $4 AND due_at = $5', [
          ctx.tenantId,
          a.cohortId,
          a.scenarioId,
          a.scenarioVersion,
          a.dueAt,
        ])
      ).rows[0];
      if (!row) throw new Error('duplicate assignment id');
      return { assignment: toAssignment(row), created: (ins.rowCount ?? 0) === 1 };
    });
  }

  async listAssignments(ctx: TenantContext): Promise<AssignmentRecord[]> {
    return (await this.rows(ctx, 'SELECT * FROM assignments WHERE tenant_id = $1 ORDER BY created_at, id', [ctx.tenantId])).map(toAssignment);
  }

  // --- tenants and numbers (routing configuration; no row-level security) ---

  async createTenant(t: TenantRecord): Promise<void> {
    const settings = parseTenantSettings(t.settings);
    try {
      await this.inTx(null, (c) =>
        c.query('INSERT INTO tenants (id, name, settings, created_at, updated_at) VALUES ($1, $2, $3, $4, $5)', [t.id, t.name, JSON.stringify(settings), t.createdAt, t.updatedAt]),
      );
    } catch (err) {
      if (isUnique(err)) throw new Error('duplicate tenant id', { cause: err });
      throw err;
    }
  }

  async getTenant(id: string): Promise<TenantRecord | undefined> {
    const r = (await this.pool.query<Row>('SELECT * FROM tenants WHERE id = $1', [id])).rows[0];
    return r ? toTenant(r) : undefined;
  }

  async listTenants(): Promise<TenantRecord[]> {
    return (await this.pool.query<Row>('SELECT * FROM tenants ORDER BY id')).rows.map(toTenant);
  }

  async updateTenantSettings(id: string, settings: TenantSettings, updatedAt: string): Promise<boolean> {
    const parsed = parseTenantSettings(settings);
    const r = await this.pool.query('UPDATE tenants SET settings = $1, updated_at = $2 WHERE id = $3', [JSON.stringify(parsed), updatedAt, id]);
    return (r.rowCount ?? 0) === 1;
  }

  async mapNumber(p: PhoneNumberRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO phone_numbers (number, tenant_id, created_at) VALUES ($1, $2, $3)
       ON CONFLICT (number) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, created_at = EXCLUDED.created_at`,
      [p.number, p.tenantId, p.createdAt],
    );
  }

  async unmapNumber(number: string): Promise<boolean> {
    return ((await this.pool.query('DELETE FROM phone_numbers WHERE number = $1', [number])).rowCount ?? 0) > 0;
  }

  async listNumbers(ctx: TenantContext): Promise<PhoneNumberRecord[]> {
    const rows = (await this.pool.query<Row>('SELECT * FROM phone_numbers WHERE tenant_id = $1 ORDER BY number', [ctx.tenantId])).rows;
    return rows.map((r) => ({ number: str(r, 'number'), tenantId: str(r, 'tenant_id'), createdAt: ts(r, 'created_at') }));
  }

  async findTenantForNumber(number: string): Promise<string | undefined> {
    const r = (await this.pool.query<Row>('SELECT tenant_id FROM phone_numbers WHERE number = $1', [number])).rows[0];
    return r ? str(r, 'tenant_id') : undefined;
  }

  /** The call establishes the tenant, so this read runs in system scope (decision 0011). */
  async findTenantForCall(callSid: string): Promise<string | undefined> {
    const r = await this.inTx('system', async (c) => (await c.query<Row>('SELECT tenant_id FROM sessions WHERE call_sid = $1 LIMIT 1', [callSid])).rows[0]);
    return r ? str(r, 'tenant_id') : undefined;
  }

  // --- drafts ---

  async createDraft(ctx: TenantContext, d: DraftRecord): Promise<void> {
    try {
      await this.changed(
        ctx,
        `INSERT INTO scenario_drafts (tenant_id, id, scenario_id, scenario_version, content, revision, status, created_by, updated_by,
           created_at, updated_at, exported_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [ctx.tenantId, d.id, d.scenarioId, d.scenarioVersion, d.content, d.revision, d.status, d.createdBy, d.updatedBy, d.createdAt, d.updatedAt, d.exportedAt ?? null],
      );
    } catch (err) {
      if (isUnique(err)) throw new Error('duplicate draft id', { cause: err });
      throw err;
    }
  }

  async getDraft(ctx: TenantContext, id: string): Promise<DraftRecord | undefined> {
    const r = await this.one(ctx, 'SELECT * FROM scenario_drafts WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, id]);
    return r ? toDraft(r) : undefined;
  }

  async listDrafts(ctx: TenantContext): Promise<DraftRecord[]> {
    return (await this.rows(ctx, 'SELECT * FROM scenario_drafts WHERE tenant_id = $1 ORDER BY updated_at DESC, id DESC', [ctx.tenantId])).map(toDraft);
  }

  updateDraft(
    ctx: TenantContext,
    id: string,
    expectedRevision: number,
    p: { scenarioId: string; scenarioVersion: string; content: string; updatedBy: string; updatedAt: string },
  ): Promise<DraftUpdateResult> {
    return this.inTx(ctx, async (c): Promise<DraftUpdateResult> => {
      const r = (
        await c.query<Row>(
          `UPDATE scenario_drafts SET scenario_id = $1, scenario_version = $2, content = $3, updated_by = $4, updated_at = $5, revision = revision + 1
           WHERE tenant_id = $6 AND id = $7 AND revision = $8 RETURNING *`,
          [p.scenarioId, p.scenarioVersion, p.content, p.updatedBy, p.updatedAt, ctx.tenantId, id, expectedRevision],
        )
      ).rows[0];
      if (r) return { ok: true, draft: toDraft(r) };
      const exists = (await c.query('SELECT 1 FROM scenario_drafts WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, id])).rowCount ?? 0;
      return { ok: false, reason: exists > 0 ? 'conflict' : 'not_found' };
    });
  }

  async markDraftExported(ctx: TenantContext, id: string, at: string): Promise<boolean> {
    return (await this.changed(ctx, "UPDATE scenario_drafts SET status = 'exported', exported_at = $1 WHERE tenant_id = $2 AND id = $3", [at, ctx.tenantId, id])) === 1;
  }

  async deleteDraft(ctx: TenantContext, id: string): Promise<boolean> {
    return (await this.changed(ctx, 'DELETE FROM scenario_drafts WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, id])) === 1;
  }
}

