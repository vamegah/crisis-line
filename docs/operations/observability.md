# Observability, limits and load

## Correlation IDs (AC10.1)

Every log line has exactly one `correlationId`:

| Context | Correlation ID |
|---|---|
| HTTP request (webhooks, dashboard API) | `req-<uuid>`, one per request. Lines about a session also carry `sessionCorrelationId` |
| Relay WebSocket before `setup` | `ws-<uuid>` per connection; `upgrade-<uuid>` for the handshake |
| Anything about a session (turns, consent, handoffs, scenario records, scoring) | the session's correlation ID, created at the voice webhook and sent to Twilio as a `<Parameter>` |
| Retention purge; trainee deletion outside a request | `job-retention-<uuid>`, `job-deletion-<uuid>` (deletions through the API use the request ID) |
| Startup and shutdown | the process ID `proc-<uuid>` |

A test runs a full call plus dashboard and background work and checks every line.

## Metrics (AC10.2)

`GET /api/metrics` (Tenant Admin token) returns, for this process since it started:

- `turnLatencyMs`: count, p50, p95 and max overall and per turn kind (`npc`, `fallback`, `clarify`, `repeat`, `handoff`, `handoff_refused`, `closing`, `unavailable`, `safety`, `stopped`, `consent`, `error`). Measured from handling the final `prompt` message to sending the first `text` reply. It excludes Twilio speech recognition, network and text-to-speech, and time the message waited in the event loop before handling started.
- Counters: `interruptions`, `model_failures` (fallback or unavailable turns), `scenarios_completed`, `sessions_ended`, `calls_rejected_caller_busy`, `calls_rejected_tenant_busy`, `calls_ended_max_duration`.
- `activeCalls`: calls holding a concurrency slot.

Each turn also logs `turn latency` with `kind`, `characterId` and `latencyMs`. `turnLatencyMs.byCharacter` gives percentiles per character (G3); turns no character answers (safety, consent) are left out of that view.

## Alerts (G5)

An alert is written as an error log line with message `ALERT` and field `alert`. It also increments a counter (`alerts_<kind>`) and is listed newest first in `recentAlerts` in `GET /api/metrics`; the last 50 are kept per process.

| Kind | Raised when |
|---|---|
| `call_dropped` | A session ends with `reconnect_timeout` or `ws_dropped_<code>` |
| `handoff_failed` | A session ends with `handoff_failed` or `handoff_timeout` |
| `model_unavailable` | A session ends because the model failed repeatedly |
| `scoring_failed` | Scoring a finished session throws, or no rubric applies |

No external notification service is called. To page someone, add a rule in the log pipeline that matches `"msg":"ALERT"`.

## Limits (AC10.3, AC10.5)

| Limit | Default | Over the limit |
|---|---|---|
| Webhook requests per client IP | 30 per minute | 429 |
| Dashboard API requests per client IP | 120 per minute | 429 |
| Dashboard API requests per tenant, across IPs and tokens (G4) | 600 per minute | 429 |
| Simultaneous calls per caller | 1 | Spoken busy message, then hangup |
| Simultaneous calls per tenant | 10 | Spoken busy message, then hangup |
| Call duration | 20 minutes | Closing message, end reason `max_duration` |
| Webhook body | 16 KB | 413 |
| Draft scenario body | 256 KB | 413 |
| WebSocket message | 64 KB | Connection closed with 1009 |

Call counts are kept in memory per process and reset on restart. A slot is freed when the session ends, and expires after the maximum call duration plus 5 minutes if no end is seen.

## Load test (P8.5)

```
node --import tsx tests/load/load-test.ts [calls=20] [turns=10]
```

The script starts the real server on loopback with a SQLite file and an instant scripted model. It runs the calls at the same time: signed webhook, WebSocket setup, DTMF consent, then the turns one after another. It prints the environment and measured figures. Results are in `docs/implementation/phase-reports/phase-8.md`. They show server overhead on one machine, not Twilio or model latency.
