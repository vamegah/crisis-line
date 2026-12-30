# 0013 PostgreSQL store with row-level security

Date: 2026-12-30
Approver: project owner (Victor Amega). Approved the G12 plan: pg-mem for default tests with the real database as the deciding run (1), row-level security as a second layer, option (a) (2), and a one-step baseline schema (3). Follows decision 0009 (Q19).

## Decision

1. **Second store.** `PostgresStore` (`src/store/postgres.ts`) implements the same `Store` interface as SQLite on a `pg` connection pool. `STORE=sqlite|postgres` picks the store for the server and the admin CLI; SQLite stays the default. `DATABASE_URL` is required for PostgreSQL and treated as a secret (masked in logs, never echoed in config errors). `DATABASE_SSL=require` (default) verifies the server certificate; `DATABASE_POOL_MAX` defaults to 10.
2. **Schema.** PostgreSQL migration 1 creates the schema SQLite has at its version 7, with `timestamptz`, `integer` and `jsonb` for tenant settings. JSON that is hashed or compared exactly (score results, scenario events, draft content) stays `text`, because `jsonb` reorders keys. `integer` rather than `bigint`, because `pg` returns `bigint` as a string. Future migrations are written for both databases.
3. **Row-level security** (migration 2). Every table with a `tenant_id` column has `ENABLE` and `FORCE ROW LEVEL SECURITY` and a policy: rows are visible when `tenant_id = current_setting('app.tenant_id')`, or in `system` scope; writes need the tenant. Every tenant operation runs in a transaction that sets `app.tenant_id`. Two reads run in `system` scope because they establish the tenant: the token lookup and the call lookup. `tenants` and `phone_numbers` are routing configuration and have no policy. The application's tenant filters stay; the policy catches a query that forgets one.
4. **Tests.** The store contract tests run on three stores: memory, SQLite, and PostgreSQL. By default the PostgreSQL store runs on pg-mem, which has no row-level security. `npm run test:pg` starts `postgres:19-alpine` (pinned by digest) from `docker-compose.test.yml` and runs the same tests, plus row-level security tests, against it as a normal role (no superuser, no BYPASSRLS). Each test store gets its own schema; the database name must end in `_test`.

## Consequences and limits

- Row-level security protects against a query that forgets its tenant filter. It does not protect against code that sets the wrong tenant or `system` scope on purpose, because the application chooses the setting.
- Superusers and roles with BYPASSRLS ignore policies. The server logs a warning at startup when the role has either.
- Sequence numbers for lifecycle events and transcript turns use `MAX + 1` with a retry on a duplicate key (up to 10 tries). The audit counter is a locked upsert.
- Run one server instance during the first start; migrations are not guarded against two instances migrating at once.
- Audit records are not called immutable: the retention purge deletes them. Restricting the database role could come later.
- No tool copies data from SQLite to PostgreSQL.
