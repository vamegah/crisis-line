import { describe, expect, it } from 'vitest';
import { ConfigError, parseStoreEnv, secretValues } from '../../src/config/env.js';
import { makeConfig } from '../helpers.js';

/** G12 store configuration (decision 0013). The URL is a placeholder with a fake password. */
const URL_WITH_PASSWORD = 'postgres://app:not%2Freal-pass@db.invalid:5432/crisisline';

describe('store configuration (G12)', () => {
  it('defaults to SQLite', () => {
    expect(parseStoreEnv({})).toEqual({ kind: 'sqlite', path: './data/crisisline.sqlite' });
    expect(makeConfig().store.kind).toBe('sqlite');
  });

  it('STORE=postgres needs a postgres URL; TLS is required by default', () => {
    expect(parseStoreEnv({ STORE: 'postgres', DATABASE_URL: URL_WITH_PASSWORD })).toEqual({ kind: 'postgres', url: URL_WITH_PASSWORD, ssl: 'require', poolMax: 10 });
    expect(parseStoreEnv({ STORE: 'postgres', DATABASE_URL: URL_WITH_PASSWORD, DATABASE_SSL: 'disable', DATABASE_POOL_MAX: '3' })).toMatchObject({ ssl: 'disable', poolMax: 3 });
    expect(() => parseStoreEnv({ STORE: 'postgres' })).toThrow(/DATABASE_URL: is required when STORE=postgres/);
    expect(() => parseStoreEnv({ STORE: 'postgres', DATABASE_URL: 'mysql://x@y/z' })).toThrow(/postgres:\/\/ or postgresql:\/\//);
    expect(() => parseStoreEnv({ STORE: 'mongo' })).toThrow(ConfigError);
    expect(() => parseStoreEnv({ STORE: 'postgres', DATABASE_URL: URL_WITH_PASSWORD, DATABASE_POOL_MAX: '0' })).toThrow(/DATABASE_POOL_MAX/);
  });

  it('never puts the URL or password in error messages, and masks both in logs', () => {
    try {
      makeConfig({ STORE: 'postgres', DATABASE_URL: URL_WITH_PASSWORD, DATABASE_SSL: 'sometimes' });
      throw new Error('expected failure');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).not.toContain('not%2Freal-pass');
      expect((err as Error).message).not.toContain('db.invalid');
    }
    const secrets = secretValues(makeConfig({ STORE: 'postgres', DATABASE_URL: URL_WITH_PASSWORD }));
    expect(secrets).toContain(URL_WITH_PASSWORD);
    expect(secrets).toContain('not%2Freal-pass');
    expect(secrets).toContain('not/real-pass');
  });
});
