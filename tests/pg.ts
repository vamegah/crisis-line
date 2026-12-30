import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { newDb } from 'pg-mem';
import { PostgresStore } from '../src/store/postgres.js';

/**
 * G12 test databases (decision 0013).
 * - Default: pg-mem, in memory, without row-level security (pg-mem has none).
 * - With DATABASE_URL_TEST: a fresh schema per store in a real PostgreSQL (docker-compose.test.yml),
 *   with row-level security. The database name must end in `_test`, so these tests can never
 *   touch another database.
 */
export const DATABASE_URL_TEST = process.env.DATABASE_URL_TEST;
export const REAL_PG = DATABASE_URL_TEST !== undefined && DATABASE_URL_TEST !== '';

export function assertTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) throw new Error('DATABASE_URL_TEST must name a database ending in _test');
}

interface Opened {
  store: PostgresStore;
  /** Pool for the same schema, for tests that inspect the database directly. */
  pool: pg.Pool;
  /** Drops the schema (real database) and closes pools. */
  cleanup: () => Promise<void>;
}

const opened: Opened[] = [];

export async function openPgStore(): Promise<Opened> {
  if (!REAL_PG) {
    const db = newDb();
    const adapter = db.adapters.createPg() as { Pool: new () => pg.Pool };
    const pool = new adapter.Pool();
    const store = await PostgresStore.open({ pool, rowLevelSecurity: false });
    const o: Opened = { store, pool, cleanup: () => store.close() };
    opened.push(o);
    return o;
  }
  const url = DATABASE_URL_TEST ?? '';
  assertTestDatabase(url);
  const schema = `t_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: url, max: 5, options: `-c search_path=${schema}` });
  const store = await PostgresStore.open({ pool });
  const o: Opened = {
    store,
    pool,
    cleanup: async () => {
      await store.close();
      const drop = new pg.Pool({ connectionString: url, max: 1 });
      await drop.query(`DROP SCHEMA ${schema} CASCADE`);
      await drop.end();
    },
  };
  opened.push(o);
  return o;
}

/** Call from afterEach. */
export async function closePgStores(): Promise<void> {
  for (const o of opened.splice(0)) await o.cleanup();
}
