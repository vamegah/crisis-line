import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * `npm run test:pg` (G12, decision 0013): starts the local PostgreSQL from
 * docker-compose.test.yml, runs every test that uses the PostgreSQL store against it, and
 * always stops the container. Needs Docker; the default `npm test` does not.
 */
const root = fileURLToPath(new URL('../', import.meta.url));
const compose = ['compose', '-f', 'docker-compose.test.yml'];
const PG_TESTS = [
  'tests/unit/store-contract.test.ts',
  'tests/unit/store-g6.test.ts',
  'tests/unit/store-tenants.test.ts',
  'tests/unit/store-drafts.test.ts',
  'tests/unit/store-postgres.test.ts',
  'tests/unit/postgres-rls.test.ts',
  'tests/unit/admin.test.ts',
  'tests/unit/privacy-store.test.ts',
  'tests/unit/scoring-service.test.ts',
  'tests/integration/postgres-e2e.test.ts',
];

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env): number {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

let code = run('docker', [...compose, 'up', '-d', '--wait']);
if (code !== 0) {
  process.stderr.write('Could not start the test database. Is Docker running?\n');
  process.exit(code);
}
try {
  const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
  code = run(process.execPath, [vitest, 'run', ...PG_TESTS], {
    ...process.env,
    // Test-only credentials of the local container; see docker-compose.test.yml.
    DATABASE_URL_TEST: 'postgres://crisisline_app:crisisline-test-only@127.0.0.1:55432/crisisline_test',
  });
} finally {
  run('docker', [...compose, 'down', '--volumes']);
}
process.exit(code);
