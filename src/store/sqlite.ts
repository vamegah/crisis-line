import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SessionStatus } from '../simulation/lifecycle.js';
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
 * SQLite store using Node's built-in `node:sqlite` (no native dependency).
 * Every query filters by tenant_id; the tenant comes from TenantContext, never from a request.
 * Event tables are append-only by application convention: the code issues no UPDATE or DELETE
 * on them. SQLite does not enforce this, so the store is not called immutable.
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
               connection_count, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'CREATED', 0, ?, ?)`,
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
        `UPDATE sessions SET status = ?, relay_session_id = ?, connection_count = ?, updated_at = ?, ended_at = ?, end_reason = ?
         WHERE tenant_id = ? AND id = ?`,
      )
      .run(s.status, s.relaySessionId ?? null, s.connectionCount, s.updatedAt, s.endedAt ?? null, s.endReason ?? null, ctx.tenantId, s.id);
    return Number(result.changes) === 1 ? Promise.resolve() : Promise.reject(new Error('unknown session'));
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

  ping(): Promise<void> {
    try {
      this.db.prepare('SELECT 1').get();
      return Promise.resolve();
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
