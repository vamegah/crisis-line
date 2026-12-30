# Local setup

Training simulation only. Not an emergency or crisis service.

## Requirements

- Node 26 or later (`engines` in `package.json`; the SQLite store uses the built-in `node:sqlite`). See `.nvmrc`.
- On Windows PowerShell with script execution disabled, use `npm.cmd` instead of `npm`.

## Install and check

```
npm.cmd ci
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run test
npm.cmd run build
```

Default tests use fakes. They make no calls to Twilio or any model provider.

## Configure

Copy `.env.example` to `.env` and fill in `PUBLIC_BASE_URL`, `TWILIO_AUTH_TOKEN` and `TRANSCRIPT_ENCRYPTION_KEY` (after `npm.cmd run build`, generate one with `npm.cmd run admin -- generate-key`). `.env` is git-ignored. Never commit it. Keep a safe copy of the encryption key: without it, stored transcripts cannot be read.

## Run

```
npm.cmd run build
npm.cmd start
```

Endpoints:

| Path | Purpose |
|---|---|
| `POST /voice` | Twilio voice webhook. Returns `<Connect><ConversationRelay>` TwiML |
| `GET /relay` (WebSocket) | Conversation Relay connection |
| `GET /healthz` | Liveness |
| `GET /readyz` | Readiness (session store reachable) |
| `POST /voice/action` | Twilio `<Connect action>` callback (handoffs, call end) |
| `POST /voice/pin?attempt=N` | `<Gather>` action for the optional trainee PIN (G13, only with `PIN_ENTRY_ENABLED=true`) |
| `POST /voice/menu?attempt=N` | `<Gather>` action for the scenario menu (G6, only when `SCENARIO_MENU` has more than one entry) |
| `GET /dashboard` | Trainer dashboard page |
| `/api/*` | Dashboard JSON API (bearer token required) |

Startup fails if a published scenario, persona or rubric file changed (see `content.lock.json` and `docs/dashboard/README.md`).

## Dashboard users

After `npm.cmd run build`, with the same `.env` as the server:

```
npm.cmd run admin -- create-user --role tenant_admin --label admin-1
npm.cmd run admin -- create-user --role trainer --label trainer-1
npm.cmd run admin -- create-cohort --name "Incident team"
npm.cmd run admin -- add-to-cohort --cohort <cohortId> --trainer <userId>
```

Each `create-user` prints a token once. Open `/dashboard` and paste it. Full command list: `npm.cmd run admin -- help`.

## PostgreSQL (G12, decision 0013)

SQLite is the default. To run on PostgreSQL, set `STORE=postgres` and `DATABASE_URL` (a secret; keep it out of git). The server and the admin CLI create the schema on first start; run a single instance for that first start.

- Connect as a normal role that owns the database, not a superuser and without BYPASSRLS. Otherwise row-level security does not apply, and the server logs a warning at startup.
- `DATABASE_SSL=require` (default) verifies the server certificate. Use `disable` only for a database on the same machine.
- There is no tool to copy data from an existing SQLite file.

Tests: `npm.cmd test` runs the PostgreSQL store on pg-mem (in memory, no row-level security). `npm.cmd run test:pg` needs Docker: it starts `postgres:19-alpine` from `docker-compose.test.yml` on `127.0.0.1:55432`, runs the store, row-level security and full-call tests against it, and removes the container. Its credentials are test-only placeholders.

## Tenants (G10, decision 0011)

Calls to a number nobody mapped belong to `DEFAULT_TENANT_ID`, with the settings in `.env`. To add an organization:

```
npm.cmd run admin -- create-tenant --tenant acme-training --name "Acme training"
npm.cmd run admin -- map-number --tenant acme-training --number +15555550100
npm.cmd run admin -- set-tenant --tenant acme-training --transcript-days 365 --max-calls 5 --scenarios kestrel-lane-outage-bridge@1.0.0,cobalt-ridge-billing-dispute@1.0.0
npm.cmd run admin -- create-user --tenant acme-training --role tenant_admin --label acme-admin-1
```

- Every command takes `--tenant` (default `DEFAULT_TENANT_ID`). `set-tenant --clear key,key` returns settings to the `.env` value. `list-tenants` shows tenants and their numbers.
- A tenant's `--scenarios` list is its phone menu and also limits which scenarios it can assign. Entries must be published.
- `--auto-enroll-cohort` must be a cohort of that tenant. `AUTO_ENROLL_COHORT_ID` in `.env` applies to the default tenant only.
- Point each mapped Twilio number's Voice URL at the same `PUBLIC_BASE_URL/voice`; the server picks the tenant from the dialed number.

## Shipping a dashboard draft (G11, decision 0012)

```
npm.cmd run admin -- export-draft --draft <draftId>          # add --tenant <id> for other tenants
npm.cmd run admin -- publish --scenario <id>@<version>
npm.cmd run admin -- publish --rubric <rubricId>@<version>   # only if the draft has a rubric
git add scenarios characters rubrics content.lock.json
```

`export-draft` refuses a draft with problems and never overwrites an existing file. Review the written files before committing; the commit is the approval step for new content. Restart the server to load them, and add the new version to `SCENARIO_MENU` or a tenant menu to offer it on the phone.

## Scenario menu and PINs (G6, G13; decision 0010)

- Phone menu: set `SCENARIO_MENU` to published `id@version` entries in key order, for example all four scenarios (see `.env.example`). Startup fails if an entry is not published. Empty means the default scenario, with no menu.
- PINs: set `PIN_ENTRY_ENABLED=true`, then `npm.cmd run admin -- set-pin --trainee-user <userId>` (or `--trainee <traineeId>`). It prints 8 digits once; give them to the trainee. `clear-pin --trainee <traineeId>` removes a PIN.
- Each setup step is an extra Twilio request. If several calls start at once, raise `RATE_LIMIT_PER_MINUTE` (default 30 per client IP).

## Connect a Twilio number (not yet verified live, task P1.13)

1. Conversation Relay is not available on Twilio trial accounts. Upgrade the account first.
2. In Console, accept the Predictive and Generative AI/ML Features Addendum (Voice > Settings).
3. Expose the server on a public https URL (for example a tunnel) and set `PUBLIC_BASE_URL` to exactly that URL. Set `TRUST_PROXY=true` behind a tunnel.
4. Set the number's (or TwiML App's) Voice URL to `PUBLIC_BASE_URL/voice`, method POST.
5. Make sure `content.lock.json` matches the content (`npm run admin -- verify-content`); startup fails otherwise.
6. Call the number. You should hear the training notice and the consent question. With the offline stand-in model, Mara answers with fixed holding lines until the OpenAI adapter is added.
