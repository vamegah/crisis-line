# Phase 2 report: scenario engine and state machine

Date: 2026-12-29
Branch: `feat/phase-2-scenario-engine`
Status: GATE PASSED on offline evidence. Live calls deferred (decision 0002).

## Gate results (final run p2b, after all fixes)

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` | exit 0 |
| Lint | `npm.cmd run lint` | exit 0, 0 problems |
| Tests | `npm.cmd run test` | exit 0. 15 files, 155 tests, 155 passed. 20.5 s |
| Build | `npm.cmd run build` | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |

Fixed during the phase: seven lint errors (unnecessary type assertions, one always-true condition, one unbound method in a test). All were fixed in code; no rule was disabled.

No new dependencies. SQLite uses Node's built-in `node:sqlite` (Node 26.15.1, no warning). `engines.node` raised to `>=26`.

## What was built

| Task | Files |
|---|---|
| P2.1 Scenario schema and loader | `src/scenarios/schema.ts`, `src/scenarios/registry.ts` |
| P2.2 Reducer, events, replay, state hash | `src/scenarios/engine.ts`, `src/scenarios/conditions.ts`, `src/simulation/scenario-service.ts` |
| P2.3 Fact store and disclosure | `authorizedFacts` and `fact_disclosure_requested` in `engine.ts` |
| P2.4 Timeline, pause, resume, restart | `engine.ts` records; stored per event in `scenario_events` |
| P2.5 Outcomes and learning objectives | scenario schema, demo scenario |
| P2.6 Demo scenario | `scenarios/harbor-freight-ransomware/1.0.0.json`, `docs/scenarios/harbor-freight-ransomware.md` |
| P2.7 Tenant-scoped repositories, SQLite, migrations | `src/store/types.ts`, `src/store/sqlite.ts`, `src/store/memory.ts` |
| P2.8 Safety module and pipeline wiring | `src/safety/detect.ts`, `src/safety/notices.ts`, `src/simulation/relay-connection.ts`, `docs/safety/safety-checks.md` |

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| AC3.1 Invalid scenario gives path-level errors | Met | `scenario-schema.test.ts` |
| AC3.2 Session stores scenario id and version | Met | session and store contract tests |
| AC3.3 Replay gives identical state hash | Met | engine and scenario-service tests |
| AC3.4 Undefined transition rejected, state unchanged, logged | Met | engine tests |
| AC3.5 Transitions record from, to, reason, trigger seq | Met | engine and service tests |
| AC3.6 No outcome outside a terminal stage | Met | property test, 200 random runs of 25 events |
| AC3.7 Pause, resume, restart with timeline events | Met | engine tests |
| AC3.8 Gap-free sequence numbers | Met | store contract tests, event order check |
| AC4.1 Hidden facts excluded until condition holds | Met | canary test on `authorizedFacts` |
| AC4.2 Disclosure recorded with evidence turn | Met | engine test |
| AC2.2 Stop phrase ends the scenario in one turn | Met | unit and integration tests |
| AC2.3 Emergency stops fiction, no model or scenario call | Met | unit and integration tests |
| AC2.6 Deterministic safety function with documented limits | Met | `safety.test.ts`, `docs/safety/safety-checks.md` |
| AC7.3 Wrong tenant sees nothing (partial, Phase 5 completes) | Met for sessions and events | store contract tests, both stores |

## Security and privacy findings

- Caller speech is never stored. Scenario events hold event bodies (signals, ids) only. A test checks that caller words do not appear in stored events.
- Stored state hashes are checked on every load; a tampered event raises `ScenarioIntegrityError`.
- Event tables are append-only by convention only. SQLite does not enforce it, so the store is not called immutable.
- The safety check is keyword-based. It misses some real emergencies and may fire on fiction. It is a safeguard, not a detector.

## Not done or unverified

- During calls, trainee signals are empty, so trust and tension do not move yet. Signals come from Phase 3 (validated model observations) and Phase 6 (detectors).
- Whether Twilio finishes speaking the safety message before `end` takes effect is unverified. The server waits `SAFETY_END_DELAY_MS` (12 s) first.
- Store failures on shutdown are logged but not retried.
