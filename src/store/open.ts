import pg from 'pg';
import type { Logger } from 'pino';
import type { StoreConfig } from '../config/env.js';
import { PostgresStore } from './postgres.js';
import { SqliteStore } from './sqlite.js';
import type { Store } from './types.js';

/** G12: opens the configured store (decision 0013). `close` releases files or connections. */
export async function openStore(config: StoreConfig, logger?: Logger): Promise<{ store: Store; close: () => Promise<void> }> {
  if (config.kind === 'sqlite') {
    const store = new SqliteStore(config.path);
    return {
      store,
      close: () => {
        store.close();
        return Promise.resolve();
      },
    };
  }
  const pool = new pg.Pool({
    connectionString: config.url,
    max: config.poolMax,
    // `require` verifies the server certificate against the system's trusted CAs.
    ssl: config.ssl === 'require' ? { rejectUnauthorized: true } : false,
  });
  // Connection errors of idle clients are reported here; never log the connection string.
  pool.on('error', (err) => {
    logger?.error({ err: { name: err.name, message: err.message } }, 'postgres pool error');
  });
  const store = await PostgresStore.open({ pool });
  const rls = await store.rlsEnforced();
  if (rls === false) {
    logger?.warn('postgres role is a superuser or has BYPASSRLS: row-level security is not enforced; use a normal application role');
  } else {
    logger?.info({ rowLevelSecurity: rls === true ? 'enforced' : 'unknown' }, 'postgres store opened');
  }
  return { store, close: () => store.close() };
}
