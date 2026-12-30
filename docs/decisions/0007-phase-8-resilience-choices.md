# 0007 Phase 8 resilience choices

Date: 2026-12-29
Approver: project owner (Victor Amega), "go with the recommendations"

## Decisions

| Topic | Decision | Rejected |
|---|---|---|
| Duplicate caller turns | Not deduplicated: Relay `prompt` messages carry no id and Twilio documents no redelivery. Duplicates are tested where an id exists (webhook CallSid, `setup`, `<Connect action>` handoffData, scenario event seq) | Ignoring an identical turn within 1.5 s (would drop real repeats such as "yes... yes") |
| Concurrent calls | 1 per caller, 10 per tenant (`MAX_CONCURRENT_CALLS_PER_CALLER`, `MAX_CONCURRENT_CALLS_PER_TENANT`). In-memory per process. Over the limit: spoken busy message and hangup (HTTP 200 TwiML) | Store-based counting (stale sessions after a restart would block slots) |
| Maximum call duration | `MAX_CALL_DURATION_MS`, default 20 minutes, from session creation across reconnects and handoffs; closing message, end reason `max_duration` | No cap |
| Metrics | `GET /api/metrics` (Tenant Admin only) plus a `turn latency` log line per turn | Unauthenticated `/metrics` |
| Load test | Local script, 20 simultaneous calls x 10 turns, instant scripted model; report states the environment | Remote or cloud load test |

## Consequences

- Call slots reset when the process restarts, and are per process: running several instances multiplies the limits.
- The per-caller key is the trainee caller key when `TRAINEE_KEY_SECRET` is set, otherwise an HMAC with a random per-process salt. The raw number is never kept.
- Callers whose number is not in E.164 form (for example SIP or client calls) count only toward the tenant limit.
