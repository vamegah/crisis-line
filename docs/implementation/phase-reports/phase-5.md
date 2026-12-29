# Phase 5 report: persistence, consent, retention, redaction, isolation

Date: 2026-12-29
Branch: `feat/phase-5-persistence`
Status: GATE PASSED on offline evidence (fake model, fake transport, signed fake Twilio requests, in-memory and SQLite stores). No live calls (decision 0002). Choices approved in decision 0004.

## Gate results (final run p5b)

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` | exit 0 |
| Lint | `npm.cmd run lint` | exit 0, 0 problems |
| Tests | `npm.cmd run test` | exit 0. 23 files, 317 tests, 317 passed. 31.4 s |
| Build | `npm.cmd run build` | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |

No new dependencies. Earlier run p5a (typecheck, lint, test) also passed: 317 of 317.

## What was built

| Task | Files |
|---|---|
| P5.1 Persist consented, redacted transcript turns with engine turn ids (`T<seq>`, `N<seq>`, `G<seq>` for handoff greetings); SQLite migration v2 | `src/memory/transcript.ts`, `src/store/{types,memory,sqlite}.ts`, `src/simulation/dialogue-service.ts`, `src/handoffs/controller.ts` |
| P5.2 Resume after restart: state replayed from scenario events (hash checked), history reloaded from the session's own transcript | `src/simulation/dialogue-service.ts` (`hydrate`), `src/memory/conversation.ts` |
| P5.3 Deterministic summary from engine state, added to the prompt once turns fall out of memory, stored under consent | `src/memory/summary.ts`, `src/characters/prompt.ts` |
| P5.4 Consent question after the training notice, DTMF (1/2) or voice, one repeat, recorded in `consents` and `audit_log` | `src/consent/{consent,service}.ts`, `src/safety/notices.ts`, `src/simulation/relay-connection.ts`, `src/voice/{twiml,webhook,ws}.ts` |
| P5.5 Redaction of emails, phone-like numbers, long digit runs and introduced names before every transcript write | `src/privacy/redact.ts`, `docs/privacy/README.md` |
| P5.6 Retention settings, purge with audit entry, scheduled purge | `src/privacy/retention.ts`, `src/config/env.ts`, `.env.example`, `src/app.ts` |
| P5.7 Pseudonymous trainees (HMAC caller key), trainee deletion with audit entry | `src/privacy/trainee-key.ts`, `src/privacy/retention.ts` |
| P5.8 Isolation tests: 2 tenants x 2 trainees x 2 sessions on both stores; no cross-session memory | `tests/unit/privacy-store.test.ts`, `tests/unit/privacy.test.ts` |
| Tests | new `tests/unit/privacy.test.ts`, `tests/unit/privacy-store.test.ts`; updated `relay-connection`, `config`, `store-contract`, `voice-flow` tests, `tests/helpers.ts` |
| Docs | `docs/privacy/README.md`, `docs/decisions/0004-phase-5-privacy-choices.md`, `docs/integration-evidence.md` (DTMF) |

Existing tests changed because behavior changed, not to pass: integration tests now answer the consent question before speaking to the character; the migration test expects schema versions `[1, 2]`.

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| AC2.5 Transcript persistence only after consent recorded in the audit log | Met | no rows while pending or declined; rows and `consent.granted` audit entry after DTMF 1 (unit and integration) |
| AC7.1 History, state, disclosed facts, handoffs persist per session | Met | scenario events (Phase 2) plus consented transcript turns including handoff turns |
| AC7.2 Resumed session reproduces the same state hash | Met | SQLite file closed and reopened with new services; same hash; history reloaded |
| AC7.3 Wrong tenant or session returns nothing | Met | isolation contract on both stores |
| AC7.4 Retention configurable per tenant; purge deletes expired records and audits; fake clock | Met for the single configured tenant (`policyFor` per tenant, values from env) | retention tests at days 29, 31, 91 |
| AC7.5 Trainee deletion removes sessions and transcripts, audit entry without personal content | Met (service method; no HTTP route until RBAC) | deletion tests; refused while a session is live |
| AC7.6 Cross-session memory off by default | Met (no such feature) | second call of the same trainee starts with empty history |
| AC7.7 Audit log called append-only, not immutable | Met | code comments and `docs/privacy/README.md` |
| AC7.8 Redaction before persistence with documented limits | Met | redaction tests; limits in `docs/privacy/README.md` |

## Security and privacy findings

- The consent switch is enforced in one place: `TranscriptService` re-reads `consent_status` from the store before every write, so a stale session object or a connection without the consent service cannot save a transcript (test).
- The caller number is used only to compute an HMAC caller key; integration tests check it is not stored in the trainee row and not logged. `TRAINEE_KEY_SECRET` is added to the log-secret list.
- Audit entries carry ids, methods and counts only; tests check no names or caller keys appear.
- Consent answers never reach the model or the scenario engine. Safety checks still run first.
- A failed transcript or consent write is logged and the call continues; a failed consent write leaves the session `pending`, so nothing is saved.

## Not done, unverified, or known limits

- UNVERIFIED (live call): whether a DTMF key pressed during the non-interruptible welcome greeting is delivered.
- The welcome greeting is longer now (notice plus consent question, about 30 seconds of speech).
- Session records, lifecycle events and scenario events have no retention purge yet. They hold no speech, but they are kept until trainee deletion. Score retention comes with Phase 6.
- Retention values are per tenant in code but come from env for the one configured tenant. No per-tenant settings table yet.
- Trainee deletion has no HTTP route or authorization yet (Phase 7 RBAC). It does not clear in-process memory of a live session; it refuses while a session is live instead.
- After a server restart, sessions that were `DISCONNECTED` lose their reconnect timer and stay open until a reconnect or a new end event.
- Redaction is pattern-based; limits are listed in `docs/privacy/README.md`. The stored NPC line is the full line, not the part heard before an interruption.
- Transcript writes are not idempotent: a retried turn would be stored twice. Turns are written once per handled prompt, so this needs a duplicate prompt from Twilio to happen.
