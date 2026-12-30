# Phase 8 report: end-to-end flows and resilience

Date: 2026-12-29
Branch: `feat/phase-8-resilience`
Status: GATE PASSED on offline evidence. P8.6 (live full call) is DEFERRED (decision 0002): it needs Twilio credit and an OpenAI key. Choices approved in decision 0007.

## Gate results (final run p8b)

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` | exit 0 |
| Lint | `npm.cmd run lint` | exit 0, 0 problems |
| Tests | `npm.cmd run test` | exit 0. 30 files, 412 tests, 412 passed. 29.0 s |
| Build | `npm.cmd run build` | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |

No new dependencies. Earlier runs:
- p8t1 (typecheck, lint, test): 395 of 395 passed. Lint found 1 error: Fastify's `requestIdLogLabel` option is deprecated. I replaced it with `logController: new LogController({ requestIdLogLabel })`, checked against the installed fastify 5.12.10 types and runtime export.
- p8a: 412 of 412 passed. Lint found 3 errors in new tests (unnecessary optional chains and a boolean comparison); all fixed.

## Load test (P8.5): measured, this machine only

Command: `node --import tsx tests/load/load-test.ts 20 10`, then the same with `1 10` as a baseline. Run 2026-12-29.

Environment: Node v26.15.1, Windows 10.0.19045, Intel Core i7-7500U at 2.70 GHz (4 logical cores), 11.9 GB RAM (2.8 GB free). SQLite file in the OS temp folder, instant scripted model (no provider), loopback only, no Twilio, logging off.

| Run | Calls x turns | Completed | Errors | Wall time | Server turn latency p50 / p95 / max | Client round trip p50 / p95 / max |
|---|---|---|---|---|---|---|
| 20 simultaneous calls | 20 x 10 | 20 | 0 | 4426 ms | 12.26 / 33.54 / 45.32 ms | 335.58 / 385.26 / 390.49 ms |
| Baseline, 1 call | 1 x 10 | 1 | 0 | 300 ms | 7.89 / 23.03 / 23.03 ms | 10.22 / 31.81 / 31.81 ms |

The server figure starts when a turn is handled. The client figure includes time the message waited in the queue. With 20 callers each sending the next turn as soon as the reply arrives, turns queue on the single Node event loop: SQLite writes in `node:sqlite` are synchronous. That gives about 45 turns per second on this laptop. Real callers pause for speech recognition and text-to-speech between turns, so this test is harsher than real traffic, but it is not a measurement of real traffic. None of these figures include Twilio or a real model.

## What was built

| Task | Files |
|---|---|
| P8.1 Scripted end-to-end call: webhook, consent, turns, handoff, stop phrase, automatic score, trainer view through the API | `tests/integration/e2e.test.ts`, `tests/integration/harness.ts` |
| P8.2 Failure injection: duplicate setup, prompt after end, delayed setup after the reconnect window, late model reply after a timeout (plus existing tests for drops, model errors, duplicate webhooks, duplicate and late `<Connect action>`, duplicate scenario seq) | `tests/integration/resilience.test.ts`, `tests/unit/observability.test.ts` |
| P8.3 Per-turn latency and counters, `GET /api/metrics` (Tenant Admin), `turn latency` log line | `src/observability/metrics.ts`, `src/simulation/relay-connection.ts`, `src/admin/{routes,rbac}.ts` |
| P8.4 Concurrent call caps per caller and tenant (race-safe reservation), busy TwiML, max call duration, WebSocket and body size tests | `src/voice/call-limits.ts`, `src/voice/webhook.ts`, `src/app.ts`, `src/config/env.ts`, `src/safety/notices.ts` |
| AC10.1 Correlation ID on every log line: request IDs as `correlationId`, per-connection and per-job IDs, process fallback via a pino mixin | `src/observability/logger.ts`, `src/app.ts`, `src/voice/ws.ts`, `src/memory/transcript.ts`, `src/handoffs/controller.ts`, `src/privacy/retention.ts`, `src/simulation/session-service.ts` |
| P8.5 Load test script and measured report | `tests/load/load-test.ts`, this report |
| Docs | `docs/operations/observability.md`, `docs/decisions/0007-phase-8-resilience-choices.md` |

Existing tests changed because signatures changed: `HandoffController.armTimeout` takes the session (with its correlation ID) instead of the id, and the dashboard role matrix includes `/api/metrics`.

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| AC10.1 Correlation ID on each request, event and log line | Met | log scan test over a full call, a rejected webhook, dashboard and purge; exactly one `correlationId` per line |
| AC10.2 Per-turn latency measured and exposed; environment stated; no unmeasured figures | Met for server-side latency (exact test with an injected clock; load test above). End-to-end latency with Twilio and a real model is UNMEASURED until P8.6 |
| AC10.3 Concurrent session caps per caller and tenant with a defined response | Met | per-caller, per-tenant and parallel webhook tests; busy TwiML |
| AC10.4 WebSocket drop, model error, duplicate event, delayed event each tested | Met | see P8.2 row |
| AC10.5 Bodies size-limited and validated at the boundary | Met | 413 for webhook and dashboard bodies, 1009 for WebSocket messages; schemas at every boundary (earlier phases) |

## Security findings

- The concurrency key is never the raw number. Slot reservation is synchronous, so parallel webhooks cannot exceed the cap (test with 5 simultaneous webhooks and a cap of 2).
- A repeated webhook for an existing call is answered without taking a new slot, so Twilio retries are not mistaken for abuse.
- `/api/metrics` is Tenant Admin only and holds counts and timings, no speech or numbers.
- The 20-minute call cap limits toll exposure per call. Calls are also capped per caller and tenant.

## Not done, unverified, or known limits

- P8.6 LIVE full call (interruption, handoff, scoring, dashboard on a real phone call): DEFERRED (decision 0002). R1 to R9 behavior on real Twilio audio is unverified.
- Caller turns are not deduplicated (decision 0007).
- Call limits and metrics are per process and reset on restart.
- Under heavy simultaneous load, one Node process queues turns (load test). Running more than one process would need shared call counting.
- The latency figure excludes time a message waits in the event loop before handling.
