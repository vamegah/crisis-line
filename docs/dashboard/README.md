# Dashboard and access control

Every page and API response carries the label SIMULATION. The data is from training calls with fictional scenarios.

## Sign-in

- An admin creates users with the command line (`npm run admin -- create-user ...`). Each user gets a bearer token, printed once. Only its SHA-256 hash is stored.
- Tokens expire (default 30 days, `--days` 1 to 365) and can be revoked (`revoke-token`). `issue-token` gives an existing user a new token.
- The browser keeps the token in `sessionStorage` for the open tab only and sends it as `Authorization: Bearer ...`. No cookies, so no CSRF exposure.
- The tenant, user and role come from the stored token and user. Any tenant id sent by the client (query, header, body) is ignored.
- Single sign-on is out of scope for CORE (decision 0001, Q3).

## Roles

| Action | Trainee | Trainer | Scenario Author | Tenant Admin |
|---|---|---|---|---|
| Sessions: list and view (transcript, timeline, handoffs, scores, feedback) | own | cohort | no | all |
| Re-score a session | no | cohort | no | all |
| Trainee report | own | cohort | no | all |
| Cohort report | no | cohort | no | all |
| List scenario versions (titles only) | no | yes | yes | yes |
| View a full scenario definition, including hidden facts | no | no | yes | yes |
| Validate a draft scenario | no | no | yes | yes |
| Delete a trainee | no | no | no | yes |
| Read the audit log | no | no | no | yes |
| Create a scenario assignment (G6) | no | own cohorts | no | any cohort |
| List assignments with completion (G6) | own progress | own cohorts | no | all |
| Read own tenant settings and numbers (G10) | no | no | no | yes |
| Create, edit, check and delete scenario drafts (G11) | no | no | yes | yes |

The role check runs before each handler (403 when denied). Session data is then filtered by trainee: a session outside the caller's scope returns 404, the same as one that does not exist. Calls not linked to a trainee are visible to Tenant Admins only.

Trainers list scenarios (AC9.1) but cannot read hidden facts; that needs Scenario Author or Tenant Admin.

## Cohorts and trainee links

- `create-cohort --name ...`, then `add-to-cohort --cohort <id> --trainer <userId>` or `--trainee <traineeId>` or `--trainee-user <userId>`.
- Optional, for judging only: `AUTO_ENROLL_COHORT_ID=<cohortId>` adds every caller's trainee to that cohort automatically (decision 0008). Off by default.
- `link-trainee --user <userId> --phone <+E164>` links a trainee login to their calls. It derives the same pseudonymous key that calls use (needs `TRAINEE_KEY_SECRET`). The number is not stored, but it may remain in shell history.

## Reports

Computed over finished sessions (terminal status) the caller may see, grouped by scenario version:

| Figure | Definition |
|---|---|
| Finished sessions | Sessions in a terminal status |
| Completed | Finished sessions whose scenario reached an outcome (success, partial or failure) |
| Completion % | Completed / finished sessions, one decimal |
| Scored | Finished sessions whose latest score record is `scored` |
| Average score % | Mean of the latest overall percent of scored sessions, one decimal |

| Missed rubric items (G1) | Per rubric dimension: in how many scored sessions it counted (`assessed`) and how many of those did not achieve it (`missed`), most missed first |

A reconciliation test recomputes these from the store (AC9.3, and the G1 test for missed items).

## Scenario versions (AC9.7)

Scenario, persona and rubric files stay in git. `content.lock.json` holds a hash of every published scenario version with its persona files, and every published rubric version.

- Startup fails if a published file was changed or removed. A change means a new version file (for example `scenarios/<id>/1.1.0.json`), then `npm run admin -- publish --scenario <id>@1.1.0`.
- Only published versions are used: the default scenario must be published, and only published rubrics score sessions.
- Authors can check a draft with `POST /api/scenarios/validate`; a draft that reuses a published version number is rejected.
- `npm run admin -- verify-content` runs the same check as startup.
- Persona sheets for a new scenario version go in `characters/<id>@<version>.json` (G8) and are locked with that version when it is published.

## API

| Method and path | Permission |
|---|---|
| `GET /api/me` | any signed-in user |
| `GET /api/sessions` | sessions.read |
| `GET /api/sessions/:id` | sessions.read |
| `POST /api/sessions/:id/rescore` | scores.rescore |
| `GET /api/reports/cohort` | reports.cohort |
| `GET /api/reports/trainees/:traineeId` | reports.trainee |
| `GET /api/scenarios` | scenarios.list |
| `GET /api/scenarios/:id/:version` | scenarios.read |
| `POST /api/scenarios/validate` | scenarios.validate (body up to 256 KB) |
| `DELETE /api/trainees/:traineeId` | trainees.delete |
| `GET /api/audit` | audit.read |
| `POST /api/assignments` | assignments.create; body `{ cohortId, scenario: "id@version", dueAt }` |
| `GET /api/tenant` | tenant.read (Tenant Admin): own tenant's configured and effective settings and mapped numbers (G10) |
| `GET /api/drafts` | drafts.read: the tenant's drafts, newest first (G11) |
| `POST /api/drafts` | drafts.write; body `{ template: "blank" }` or `{ from: "id@version", version: "x.y.z" }` |
| `GET /api/drafts/:id` | drafts.read: content plus problems and warnings |
| `PUT /api/drafts/:id` | drafts.write; body `{ revision, content: { scenario, personas, rubric? } }`, up to 256 KB; 409 if the revision is stale |
| `DELETE /api/drafts/:id` | drafts.write |
| `GET /api/assignments` | assignments.read |

Responses are `no-store`.

## Scenario drafts (G11, decision 0012)

- The Drafts view lists the tenant's drafts. Start from the starter template, or copy a published version under a new version number.
- A draft has three parts: personas (a form, one per character), the scenario (JSON) and an optional rubric (JSON). "Check and save" runs the same checks as server startup and lists problems by path, for example `personas[0] (renee-holloway): fallbackLines: ...`. Drafts with problems are saved anyway.
- Warnings flag web addresses and phone-number-like text. They do not block, but scenario content must stay fictional.
- If someone else saved the draft after you opened it, your save is refused; reload and apply your changes again.
- Drafts never reach calls. To ship one, an administrator runs `npm run admin -- export-draft --draft <draftId>`, then `publish` for the scenario (and rubric), reviews the files and commits them with `content.lock.json` (see `docs/operations/local-setup.md`).

## Assignments (G6, decision 0010)

- A Trainer assigns a published scenario version to a cohort they belong to, with a deadline in the future and at most 365 days away. A Tenant Admin can assign to any cohort of the tenant. The cohort and tenant come from the server, never from the request; a cohort outside the caller's scope returns 404.
- Repeating the same cohort, scenario version and deadline returns the existing assignment (200, `created: false`). Each new assignment writes an `assignment.created` audit entry.
- A trainee has completed an assignment when one of their sessions on that version reached a scenario outcome (success, partial or failure) and ended by the deadline. This is worked out when read.
- On the phone, a trainee with exactly one open, not yet completed assignment skips the scenario menu and starts that scenario. The trainee must be identified, by PIN or caller number.
- The dashboard has an Assignments view with a create form (cohort id, scenario, due time). Cohort ids come from the CLI; there is no cohort list in the API yet. Requests are rate limited per client IP (`DASHBOARD_RATE_LIMIT_PER_MINUTE`, default 120) and per tenant (`DASHBOARD_TENANT_RATE_LIMIT_PER_MINUTE`, default 600).

## Page security

`/dashboard` is plain HTML and JavaScript with no dependencies. It is served with `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; ...`, `X-Frame-Options: DENY` and `nosniff`. All API text is rendered with `textContent`; lint rules forbid `innerHTML`, `outerHTML` and `insertAdjacentHTML` in `public/`.

Redesign (2026-12-31): the page is still plain JavaScript with no build step and no dependencies, under the same policy. Icons are built as SVG elements with `createElementNS`, never from markup. The page has no inline scripts or styles (a test checks this).

## Layout

- **Sidebar** with the CrisisLine mark, the sections the signed-in role can use, Help, the signed-in user and Sign out. Hiding a section is for display only; the server still checks every request. On narrow screens the sidebar becomes a top bar with a menu button.
- **Simulation banner** on every screen, unchanged.
- **Hash routes** so the browser's back button and links work: `#/dashboard`, `#/sessions`, `#/sessions/<id>`, `#/cohorts`, `#/assignments`, `#/scenarios`, `#/drafts`, `#/drafts/<id>`, `#/help`.
- **Dashboard:** summary cards, the 5 latest sessions, open assignments and the 3 most missed rubric items, all from the existing API.
- **Summary cards** on Dashboard and Sessions use the cohort report's definitions when the role may read it (completed = an outcome was reached, over finished sessions); otherwise they are counted from the session list.
- **Sessions:** search by session or scenario, and filters for status and consent, all in the browser. Session IDs show their first block; the full ID is in the tooltip and on the detail page.
- **Cohort report:** the trainee count is a badge. The report covers every trainee the user can see; it has no per-cohort choice (that would need an API change).
- **Scenarios:** "New draft" opens Drafts; scenarios are only published from checked drafts with the command line.

Components in `public/dashboard/app.js`: `PageHeader`, `MetricCard`, `Card`/`FormCard`, `DataTable`, `EmptyState`, `Notice`, `StatusBadge`, `field`.

## Third-party assets

`public/dashboard/icons.js` holds 39 icons from Lucide (https://lucide.dev), copied from the npm package `lucide-static` 1.98.0 (`icon-nodes.json`). The file carries Lucide's ISC license and, for icons derived from Feather, Feather's MIT license, as the licenses require. `public/dashboard/sign-in.svg` is an original drawing for this project. Fonts are the system font stack; nothing is loaded from other sites.
