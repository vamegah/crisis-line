# Phase 7 report: dashboard, access control, reports, scenario versioning

Date: 2026-12-29
Branch: `feat/phase-7-dashboard`
Status: GATE PASSED on offline evidence (Fastify inject against the real app, in-memory and SQLite stores, the built admin CLI on a throwaway database). The dashboard page was not opened in a browser. No live calls (decision 0002). Choices approved in decision 0006.

## Gate results (final run p7b)

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` | exit 0 |
| Lint | `npm.cmd run lint` | exit 0, 0 problems (now also lints `public/**/*.js`) |
| Tests | `npm.cmd run test` | exit 0. 27 files, 395 tests, 395 passed. 31.3 s |
| Build | `npm.cmd run build` | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |

No new dependencies. Earlier runs:
- p7t1 (typecheck, lint): lint found 6 errors. The browser file was not excluded from type-aware linting; there were 2 unnecessary type annotations, 2 missing `return await` inside `try`, and 1 useless `void`. All were fixed in code. The ESLint change adds a browser-file block with type checking off and bans on `innerHTML`, `outerHTML` and `insertAdjacentHTML`.
- p7a (typecheck, lint, test): passed, 395 of 395.

Built CLI check (`node dist/admin/cli.js`, throwaway `DATABASE_PATH`): `verify-content` exit 0 with no issues; `create-user --role trainer` exit 0 and printed a token (not recorded here); `create-user --role root` exit 1 with "role must be one of: ...".

## What was built

| Task | Files |
|---|---|
| P7.1 Bearer tokens (hash only, expiry, revocation), RBAC permission matrix and trainee scope, admin commands and CLI | `src/admin/{auth,rbac,commands,cli}.ts`, `src/store/{types,memory,sqlite}.ts` (migration v4), `package.json` (`admin` script) |
| P7.2 Read API: sessions, session view (scenario version, timeline, handoffs, transcript, scores, feedback), re-score, trainee deletion, audit | `src/admin/routes.ts`, `src/reports/service.ts`, `src/app.ts` |
| P7.3 Published content lock for scenarios, personas and rubrics; startup check; only published versions used; draft validation endpoint | `src/scenarios/content-lock.ts`, `content.lock.json`, `src/server.ts`, `src/util/canonical.ts` |
| P7.4 Trainee and cohort reports | `src/reports/service.ts` |
| P7.5 Dashboard page with SIMULATION banner, strict CSP, textContent-only rendering | `public/dashboard/{index.html,app.js,style.css}`, `src/admin/dashboard.ts`, `eslint.config.mjs` |
| P7.6 Role-denial, scope, tenant, reconciliation tests | `tests/integration/dashboard.test.ts`, `tests/unit/admin.test.ts` |
| Docs | `docs/dashboard/README.md`, `docs/decisions/0006-phase-7-dashboard-access.md`, `docs/operations/local-setup.md` |

Existing tests changed because contracts changed: the app takes `publishedScenarios`, and schema versions are now `[1, 2, 3, 4]`.

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| AC9.1 Trainers list scenarios and sessions and open a session with transcript, timeline, handoffs, scores, feedback | Met | session view test |
| AC9.2 Session view shows the scenario version | Met | same test |
| AC9.3 Dashboard figures equal values recomputed from the store | Met | reconciliation test for trainer and admin scopes |
| AC9.4 Four roles; server-side denial of everything outside the role; a denial test per role | Met | matrix test over 10 endpoints for each role, plus scope tests |
| AC9.5 Tenant from the principal; client tenant ignored | Met | query, header and other-tenant token tests |
| AC9.6 Cohort report with completion rate and average score per scenario | Met | report tests; definitions in `docs/dashboard/README.md` |
| AC9.7 Scenario edits create a new version; published versions not edited in place | Met | lock tests: in-place edit, removal and re-publish fail; reformatting passes; new version publishes alongside |
| AC2.4 Every dashboard view and report shows SIMULATION | Met | banner on the page; `label: "SIMULATION"` on every API response (test) |

## Security findings

- Tokens are 32 random bytes; only SHA-256 hashes are stored. Expired, revoked and orphaned tokens get 401. Token values are not logged (the CLI prints a new token once to its own output).
- The token lookup is the only query without a tenant filter, because the token establishes the tenant. Everything else is tenant-scoped.
- Permission checks run in a `preHandler` before every handler. Object-level scope returns 404, so a trainer cannot probe for sessions outside their cohort.
- Scenario Authors see scenario content, including hidden facts, but no session data. Trainers see scenario titles only.
- The page loads no third-party code. The CSP blocks inline scripts and framing, and lint rules block HTML insertion in `public/`.
- `/api/scenarios/validate` parses untrusted JSON with the scenario schema; body limit 256 KB. It never writes anything.

## Not done, unverified, or known limits

- The page was not exercised in a real browser; only its HTML, headers and script content are tested.
- No login throttling beyond the per-IP API rate limit; tokens are long random values, so guessing is impractical.
- A phone number passed to `link-trainee` can stay in shell history.
- Persona files are named by character id, so a new scenario version with different persona sheets needs a persona loader change.
- Reports load all sessions of the tenant into memory; fine for a hackathon-scale tenant, not for large ones.
- Retention settings per tenant, SSO and an admin UI remain out of scope (EXT, decision 0001 Q3).
