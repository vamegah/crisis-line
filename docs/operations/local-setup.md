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
| `GET /call` | Browser call page (decision 0018, only when browser calling is configured) |
| `POST /call/token` | Short-lived Voice token for the page, in exchange for the judge passcode |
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

## Deploy to AWS (decision 0015; not yet run against AWS)

The full go-live order (AWS now, Twilio when the promo code arrives, live tests, judging window) is in `docs/operations/deploy-readiness.md`.

The `Deploy` workflow builds the image, creates or updates the `crisisline` CloudFormation stack in us-east-1 and starts the app behind Caddy at `https://crisisline.aerobriefs.com`. It runs after `CI` passes on `main`, or by hand from `main`, and every run waits for a reviewer. Estimated cost while the stack exists: about $21 per month.

One-time setup:

1. **Bootstrap (AWS administrator).** In the CloudFormation console (us-east-1), create a stack named `crisisline-bootstrap` from `deploy/aws/bootstrap.yml`, acknowledging IAM resources. When `bootstrap.yml` changes (for example the network permissions added 2026-12-31), update the stack: select it > Update > Replace current template > upload the new file > keep the parameters > acknowledge IAM > Submit. Set `CreateOidcProvider=false` and `ExistingOidcProviderArn` if the account already has the `token.actions.githubusercontent.com` provider. Copy the `DeployRoleArn` output.
2. **GitHub environment.** Repository Settings > Environments > New environment `production`. Add yourself as a required reviewer and limit deployment branches to `main`.
3. **Environment variables:** `AWS_DEPLOY_ROLE_ARN` (from step 1). Optional: `DOMAIN_NAME` (default `crisisline.aerobriefs.com`), `HOSTED_ZONE_ID` (Route 53 zone of the domain; empty means you add the DNS record), `INSTANCE_TYPE` (`t3.small` or `t3.medium`), `AWS_REGION` (default `us-east-1`), and app settings `DIALOGUE_PROVIDER`, `OPENAI_MODEL`, `OPENAI_REASONING_EFFORT`, `DEFAULT_TENANT_ID`, `SCENARIO_MENU`, `PIN_ENTRY_ENABLED`, `AUTO_ENROLL_COHORT_ID`, `LOG_LEVEL`, `DIALOGUE_STREAMING` and `MODEL_TURN_MAX_MS` (decision 0016), `PAST_CALL_MEMORY` (decision 0017), and for browser calling (decision 0018) `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_TWIML_APP_SID` and `BROWSER_TENANT_ID`. Empty app settings use the defaults in `.env.example`.
4. **Environment secrets:** `TWILIO_AUTH_TOKEN` and `TRANSCRIPT_ENCRYPTION_KEY` (required); `OPENAI_API_KEY` (required when `DIALOGUE_PROVIDER=openai`); `TRAINEE_KEY_SECRET` and `TRANSCRIPT_ENCRYPTION_PREVIOUS_KEYS` (optional); `TWILIO_API_KEY_SECRET` and `BROWSER_CALL_PASSCODE` (only for browser calling). Keep your own copy of the encryption key.
5. **First deploy.** Actions > Deploy > Run workflow, then approve. Without `HOSTED_ZONE_ID`, the run ends with a warning that shows the server's fixed IP. Add an A record for `crisisline.aerobriefs.com` pointing to it at your DNS host, wait for it to resolve, and run the workflow again. Caddy then gets the certificate and the run checks `https://crisisline.aerobriefs.com/readyz`.
6. **Twilio.** Set the number's Voice URL to `https://crisisline.aerobriefs.com/voice` (POST).
7. **Browser calling (optional, decision 0018).** In the Twilio Console create a Standard API key (Admin > Account management > API keys & tokens; the secret is shown once) and a TwiML App (Voice > Manage > TwiML apps) with Request URL `https://crisisline.aerobriefs.com/voice`, POST. Set `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID` and `TWILIO_TWIML_APP_SID` as variables and `TWILIO_API_KEY_SECRET` and `BROWSER_CALL_PASSCODE` as secrets, then deploy. The page is `https://crisisline.aerobriefs.com/call`. To revoke every token at once, delete the API key.

Admin commands run inside the app container. Open a shell with Session Manager (EC2 console > the `crisisline` instance > Connect > Session Manager; there is no SSH), then:

```
sudo docker exec crisisline-app node dist/admin/cli.js create-user --role tenant_admin --label admin-1
```

Changing a secret or variable takes effect on the next deploy. To remove everything, run Actions > Destroy with `crisisline` typed in the confirmation box. By default it stops the app and keeps a snapshot of the data disk (delete it in the EC2 console when no longer needed). The bootstrap stack is left in place.

## Connect a Twilio number (not yet verified live, task P1.13)

1. Conversation Relay is not available on Twilio trial accounts. Upgrade the account first.
2. In Console, accept the Predictive and Generative AI/ML Features Addendum (Voice > Settings).
3. Expose the server on a public https URL (for example a tunnel) and set `PUBLIC_BASE_URL` to exactly that URL. Set `TRUST_PROXY=true` behind a tunnel.
4. Set the number's (or TwiML App's) Voice URL to `PUBLIC_BASE_URL/voice`, method POST.
5. Make sure `content.lock.json` matches the content (`npm run admin -- verify-content`); startup fails otherwise.
6. Call the number. You should hear the training notice and the consent question. Set `DIALOGUE_PROVIDER=openai` and `OPENAI_API_KEY` for the real model (decision 0014); otherwise Mara answers with fixed holding lines from the offline stand-in.
