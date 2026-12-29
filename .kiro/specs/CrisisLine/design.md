# Design — SPEC APPROVED by user (2026-12-29). Open assumptions: Q1, Q3, Q5.

Derived from `requirements.md` (R1 to R13) and `docs/implementation/ARCHITECTURE_DECISIONS.md` (AD-01 to AD-10). Provider facts come only from `docs/integration-evidence.md`. Unknowns are marked UNVERIFIED and tracked in `docs/open-questions.md`.

Assumptions A1 to A4 from requirements.md apply. If Q1 (stack) or Q3 (tenancy) changes, sections 3, 4 and 10 change.

## 1. System context

```
Trainee phone -> Twilio number -> POST /voice (signed webhook) -> TwiML <Connect><ConversationRelay>
Twilio Conversation Relay <-- wss (signed handshake) --> CrisisLine server
CrisisLine server -> DialogueModel adapter (LLM) [fake in tests]
CrisisLine server -> Store (SQLite, behind repositories)
Trainer browser -> Dashboard HTTP API (authenticated) -> Store
```

Twilio owns STT, TTS, turn-taking and barge-in. CrisisLine owns persona, scenario state, handoff decisions, safety checks, scoring and persistence. One deployable (modular monolith). No microservices (steering rule).

## 2. Component boundaries

Dependencies point downward only. Domain modules do not import adapters.

| Layer | Module | Responsibility | Requirements |
|---|---|---|---|
| Ingress | `src/voice/` | Webhook, TwiML builder, WS server, signature checks, message schemas, call lifecycle | R1 |
| Orchestration | `src/simulation/` | Per-turn pipeline, session lock, correlation IDs, timeouts | R1, R5, R10 |
| Domain | `src/scenarios/` | Scenario schema, loader, reducer, fact store | R3, R4 |
| Domain | `src/characters/` | Persona schema, prompt builder, output validator, fallback lines | R5 |
| Domain | `src/handoffs/` | Handoff rules and controller | R6 |
| Domain | `src/safety/` | Stop and emergency detection, notices | R2 |
| Domain | `src/scoring/` | Rubrics, evidence validator, scorer, feedback builder | R8 |
| Domain | `src/memory/` | History, summaries, retention rules | R7 |
| Persistence | `src/store/` | Repository interfaces, SQLite implementation, migrations | R7, R9 |
| Adapters | `src/adapters/model/` | `DialogueModel` interface, real adapter (after Q2), fake | R5 |
| Adapters | `src/adapters/twilio/` | Signature validator, optional Twilio REST client | R1 |
| Presentation | `src/admin/`, `src/reports/` | Authenticated HTTP API and dashboard UI | R9 |
| Cross-cutting | `src/config/`, `src/observability/` | Env validation, logging with redaction, metrics | R1, R10 |

Folder names follow the master prompt (MP §4).

## 3. Call and session state machines

### 3.1 Call/session lifecycle (R1)

```
CREATED --setup--> NOTICE --notice delivered--> ACTIVE
ACTIVE --pause--> PAUSED --resume--> ACTIVE
ACTIVE --handoff authorized--> HANDOFF_PENDING --completed--> ACTIVE
HANDOFF_PENDING --timeout/failed--> ACTIVE | ENDED
ACTIVE --outcome reached--> DEBRIEF --> ENDED
ACTIVE|PAUSED --trainee stop--> STOPPED_BY_TRAINEE
ACTIVE --emergency indicator--> SAFETY_STOPPED
any --ws closed, no reconnect within window--> ENDED(reason)
```

Invalid transitions throw and are logged. Each transition is stored with reason and correlation ID.

### 3.2 Scenario state machine (R3)

Defined per scenario file. Example for the demo scenario (names fictional):

`INTRODUCTION -> INITIAL_CONTACT -> RAPPORT -> INFORMATION_GATHERING -> NEGOTIATION -> RESOLUTION -> DEBRIEF`

Terminal states carry an outcome (`success`, `partial`, `failure`). The reducer is pure: `reduce(state, event, scenarioVersion) -> { state, emittedEvents }`. Randomness and time are inputs (event fields), never read inside the reducer.

## 4. Data model (R7, R9)

All tables carry `tenant_id`. Repository methods take a `TenantContext` argument, not a raw tenant string from a request.

| Table | Key fields |
|---|---|
| `tenants` | id, name, retention settings |
| `users` | id, tenant_id, role, external_ref (no PII beyond what is needed) |
| `scenario_versions` | tenant_id, scenario_id, version, body, status (`draft`, `published`) |
| `sessions` | id, tenant_id, trainee_id, scenario_id, scenario_version, call_sid, status, started_at, ended_at, end_reason |
| `events` | tenant_id, session_id, seq, type, payload, correlation_id, ts. Unique (session_id, seq) |
| `turns` | tenant_id, session_id, turn_id, speaker, text, interrupted_at_char |
| `facts_disclosed` | tenant_id, session_id, fact_id, evidence_turn_id |
| `scores` | tenant_id, session_id, rubric_version, result, calculated_at |
| `consents` | tenant_id, session_id, kind, method, ts |
| `audit_log` | tenant_id, actor, action, target, ts |

Session state is the fold of `events`. A snapshot may be cached but is never the source of truth. `call_sid` is unique per tenant for idempotency (AC1.4).

Retention: per-tenant days for transcripts and scores. Purge job writes `audit_log`. Redaction runs in the turn write path.

Audit log is append-only by application convention. SQLite does not enforce immutability, so docs must not say so (AC7.7).

## 5. Provider adapter contracts

### 5.1 Twilio (verified in `integration-evidence.md`)

- Inbound webhook: validate `X-Twilio-Signature` with the auth token and the public URL. UNVERIFIED: exact URL used behind a tunnel. Phase 1 tests it with fixtures and then live.
- Inbound WS messages: zod discriminated union on `type` for `setup`, `prompt`, `interrupt`, `dtmf`, `info`, `error`. Unknown types are logged and ignored, never crash.
- Outbound: `text` (stream tokens, `last:true` at end), `end` (with `handoffData` string), `config`. Strict schemas reject unknown fields locally.
- `TwilioTransport` interface: `send(message)`, `close()`. A fake records messages for tests.

### 5.2 Dialogue model (R5)

```ts
interface DialogueModel {
  generate(input: DialogueInput, signal: AbortSignal): AsyncIterable<DialogueChunk>;
}
```

`DialogueInput` holds persona sheet, authorized facts, recent turns, state summary. It never holds hidden facts. Output is parsed into `{ speech, observations[] }`. UNVERIFIED: streaming and structured-output syntax for the chosen provider (Q2). The provider adapter is a stub until Q2 is answered. Phase 3 develops against the fake.

Streaming and validation: speech is buffered per sentence and checked for disclosure violations before being sent to Twilio. This adds some latency. The trade-off is measured in Phase 8.

## 6. LLM output schema and deterministic validation

```
ModelTurn { speech: string (max length), observations: Observation[] }
Observation { kind: enum, turnId, quote }
```

Validation order: schema, length, disclosure check against undisclosed facts, banned-content policy, repeat guard. Any failure produces the persona's fallback line and an event. Observations feed scoring only after the scoring validator confirms the quote matches turn text and a rule applies.

## 7. Per-turn pipeline

1. Receive `prompt` with `last:true`. Ignore partials unless enabled.
2. Idempotency check on (session, turn key).
3. Safety check. If it triggers, speak the safety message, end, stop.
4. Append trainee turn event.
5. Engine evaluates the turn against deterministic triggers (disclosure conditions, transitions, handoff rules) and applies results.
6. Build prompt from persona and authorized facts.
7. Call model with timeout. Validate. Stream sentences to Twilio.
8. Append NPC turn event with spoken text.
9. On `interrupt`, truncate the stored turn.

A per-session mutex serializes turns so two characters cannot overlap (AC6.4).

## 8. Handoff design (R6)

Rule in scenario file: `{ from: characterId, to: characterId, whenState: [...], trigger: {...} }`. The controller checks the rule, writes `handoff.requested` and `handoff.authorized`, speaks a bridging line from the current character, sends `end` with `handoffData` (JSON string with session ID and target). The `<Connect action>` handler loads the session, sets the new active character, and returns TwiML for the target's voice. Timeout or failure writes `handoff.failed` and applies recovery. This is the documented path. The in-session voice switch is not used until the Phase 4 spike confirms it (Q4).

## 9. Scoring design (R8)

Rubric file: dimensions with `id`, `weight`, `scale`, `rules[]`, `missingEvidence`. A rule is a named predicate in code (for example `isOpenQuestion(turn)`), referenced by name from the data file. The scorer takes validated evidence items and the rubric, and returns a result with references. Same input yields same output. Weights and rubric version are in the result.

## 10. Identity, tenancy and RBAC (R9)

CORE: one seeded tenant, a simple authenticated session for the dashboard (mechanism to be decided in Phase 7, pending Q3), roles enforced by middleware before handlers. Phone callers are mapped to trainee records by a trainee-specific PIN or ID entered by DTMF (brief §6). UNVERIFIED: how DTMF capture is configured (`dtmfDetection` attribute exists; behavior untested). Tenant comes from the principal or the dialed-number mapping.

## 11. Failure, retries and idempotency

| Case | Behavior |
|---|---|
| Model error or timeout | Fallback line, event logged, session continues |
| Repeated model failures (3 in a row) | Graceful end with reason `model_unavailable` |
| WS drop | `applicationReconnect` plus restore from events. Without a reconnect within the window, session ends |
| Duplicate webhook or `setup` | Return existing session |
| Duplicate `prompt` | Ignored using a turn key |
| Store unavailable | `/readyz` 503, new calls refused with a spoken apology |

## 12. Observability

Structured JSON logs with a redaction filter for tokens and phone numbers. Correlation ID from webhook through every event. Metrics: per-turn latency, interruption count, model error count, completion rate. Metrics are exported to logs in CORE. No external APM.

## 13. Threat model (summary)

| Threat | Control |
|---|---|
| Forged webhook or WS | Signature validation, tests for rejection |
| Prompt injection by trainee to reveal hidden facts | Hidden facts never enter the prompt. Output disclosure check |
| Cross-tenant or cross-trainee data access | Tenant context in repositories, isolation tests |
| Toll fraud, abuse | Rate limits, concurrency caps, max call duration, allowlist option |
| Secrets in logs or repo | Env-only config, redaction, secret-scan hook |
| Real emergency during a simulation | Safety stop and notice. Limits documented |
| Transcript privacy | Consent gate, redaction, retention, deletion |

## 14. Offline test strategy

Test runner: `vitest` (proposed). Fakes: `FakeTransport`, `FakeDialogueModel` (scripted per test), `FakeClock`, in-memory SQLite. Fixtures are synthetic. Twilio signature fixtures are generated in-test using the validator with a dummy token. Live tests live in a separate folder and script, excluded from default runs, and need explicit approval.

## 15. Deployment

Single Node process behind a public `wss://` and `https://` URL. Local development uses a tunnel (the OpenAI starter README uses ngrok). Hosting choice is open and not assumed. Secrets come from environment variables listed in `.env.example` with placeholders only.

## 16. Open design risks

- Mid-session voice switch (Q4).
- Per-sentence validation latency (measure in Phase 8).
- Signature URL computation behind proxies.
- LLM provider choice (Q2).
