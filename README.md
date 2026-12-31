# CrisisLine

**A voice-first crisis negotiation simulator.** Trainees call a phone number and negotiate with AI characters in a fictional ransomware incident. A deterministic rubric scores the call, and trainers review it in a dashboard.

> **Training simulation only.** CrisisLine is not an emergency service, crisis line or clinical service. All scenarios, people and companies are fictional. See [Safety and limitations](docs/safety-and-limitations.md).

Built for the Twilio Voice AI Hackathon (Track 2) on [Twilio Conversation Relay](https://www.twilio.com/docs/voice/conversationrelay). License: [MIT](LICENSE).

## Status

| Part | State |
|---|---|
| Voice webhook, Conversation Relay WebSocket, signatures, session lifecycle | Implemented, tested offline |
| Scenario engine, two characters (Mara Voss, Dale Pruitt), handoff between them | Implemented, tested offline |
| Three more scenarios (hostile customer, supplier crisis with a legal handoff, incident command), each with two characters and its own rubric | Implemented, tested offline |
| Key-press scenario menu, optional trainee PIN, scenario assignments with deadlines (decision 0010) | Implemented, tested offline; menu and PIN are off until configured (`SCENARIO_MENU`, `PIN_ENTRY_ENABLED`) |
| Multiple tenants: dialed number to tenant, per-tenant retention, call limits, auto-enroll cohort and scenario menu (decision 0011) | Implemented, tested offline; managed with the admin CLI |
| Scenario authoring in the dashboard: drafts with a persona form, checked on every save, exported with the CLI (decision 0012) | Implemented; API and checks tested offline, the page itself has no browser test |
| PostgreSQL store with row-level security, `STORE=postgres` (decision 0013); SQLite stays the default | Implemented; default tests on pg-mem, `npm run test:pg` against PostgreSQL in Docker |
| Safety checks, consent, redacted transcripts, retention, trainee deletion | Implemented, tested offline |
| Deterministic scoring, feedback, trainer dashboard with role-based access | Implemented, tested offline |
| Call limits, latency metrics, load test | Implemented; load test measured locally |
| Real dialogue model (OpenAI, `gpt-6.1-terra`, decision 0014) | Built, tested offline, one live check passed (3.7 s, valid reply). On with `DIALOGUE_PROVIDER=openai`; otherwise the server uses an offline stand-in that speaks fixed holding lines |
| CI on GitHub, deploy to AWS EC2 at `crisisline.aerobriefs.com` with approval, destroy workflow (decision 0015) | CI runs on GitHub. Deploy and Destroy both verified on AWS 2026-12-31; the site is down until the Twilio promo code arrives, then it is deployed again. Setup: [deploy to AWS](docs/operations/local-setup.md#deploy-to-aws-decision-0015-not-yet-run-against-aws) |
| Characters remember how a trainee's earlier calls went (outcomes and rubric results, never words), `PAST_CALL_MEMORY` (decision 0017) | Implemented, tested offline; off by default |
| Browser calling at `/call` with a judge passcode (Voice JavaScript SDK, decision 0018) | Implemented, tested offline; off until the Twilio API key, TwiML App and passcode are set. Not yet tried live |
| Live phone call | **Not done yet**: waiting for Twilio credit (decision 0002) |

695 automated tests, all offline. 690 run by default; the 5 row-level security tests need PostgreSQL in Docker (`npm run test:pg`). Details: [implementation status](docs/implementation-status.md) and the [phase reports](docs/implementation/phase-reports/). A line-by-line comparison with the project brief, including what is not built: [brief traceability](docs/brief-traceability.md).

## How a call works

1. The caller hears a training notice and is asked for consent to save a text transcript. They answer by pressing 1 or 2, or by saying yes or no.
2. **Mara Voss**, a negotiator for a fictional ransomware crew, demands payment. The trainee tries to lower tension, ask good questions, verify claims and buy time without unauthorized promises.
3. The scenario engine tracks hidden state such as trust, tension and disclosed facts, and decides what Mara may reveal. Model output is validated before it is spoken.
4. The trainee can ask for "your boss". If the scenario allows it at that stage, Mara hands the call to **Dale Pruitt** through a Conversation Relay `end` and a `<Connect action>` callback.
5. Saying "stop simulation" ends the call. An emergency phrase stops the fiction and points to real help.
6. When the call ends, a rubric scores it. Every score item cites transcript turns. Trainers see the transcript, timeline, handoffs, score and feedback.

Read more: [Architecture](docs/architecture.md) · Scenarios: [ransomware](docs/scenarios/harbor-freight-ransomware.md), [hostile customer](docs/scenarios/cobalt-ridge-billing-dispute.md), [supplier crisis](docs/scenarios/brightline-contaminated-batch.md), [incident command](docs/scenarios/kestrel-lane-outage-bridge.md) · [Characters](docs/characters/README.md) · [Scoring](docs/scoring/README.md) · [Privacy](docs/privacy/README.md) · [Dashboard](docs/dashboard/README.md) · [Safety checks](docs/safety/safety-checks.md) · [Operations](docs/operations/observability.md)

## Quick start

Requirements: Node 26 or later. On Windows PowerShell with script execution disabled, use `npm.cmd` in place of `npm`.

```
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

Tests make no calls to Twilio or any model provider.

Configure and run:

```
cp .env.example .env      # set PUBLIC_BASE_URL, TWILIO_AUTH_TOKEN, TRANSCRIPT_ENCRYPTION_KEY; never commit .env
npm run build
npm run admin -- generate-key   # prints a value for TRANSCRIPT_ENCRYPTION_KEY
npm start
```

Create a dashboard user, then open `/dashboard` and paste the printed token:

```
npm run admin -- create-user --role tenant_admin --label admin-1
```

Full setup, endpoints and connecting a Twilio number: [docs/operations/local-setup.md](docs/operations/local-setup.md).

## Project layout

| Path | Contents |
|---|---|
| `src/voice/` | Twilio webhook, `<Connect action>` handler, Relay WebSocket, TwiML, call limits |
| `src/simulation/` | Session state machine and the turn pipeline |
| `src/scenarios/`, `scenarios/` | Scenario schema, pure engine, content lock; scenario files |
| `src/characters/`, `characters/` | Persona schema, prompt builder, output validator; persona sheets |
| `src/handoffs/` | Handoff controller |
| `src/scoring/`, `rubrics/` | Predicates, scorer, feedback; rubric files |
| `src/consent/`, `src/privacy/`, `src/memory/` | Consent, redaction, retention, transcripts |
| `src/admin/`, `src/reports/`, `public/dashboard/` | Token auth, roles, API, reports, dashboard page |
| `docs/decisions/` | Decision records |
| `.kiro/` | Kiro spec (requirements, design, tasks), steering rules and hooks used to build this project |

## How it was built

The project was built with Kiro, using spec-driven development. Requirements, design and tasks are in `.kiro/specs/CrisisLine/`, and the steering rules are in `.kiro/steering/`. Each phase ended with a gate: type check, lint, tests, build, dependency audit and secret scan. The results are recorded in `docs/implementation/phase-reports/`. Decisions the owner approved are in `docs/decisions/`.
