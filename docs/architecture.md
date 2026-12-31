# Architecture

CrisisLine is one Node.js (TypeScript) service on Twilio Conversation Relay. Twilio handles the phone call, speech recognition, text-to-speech, turn-taking and barge-in. CrisisLine handles the characters, scenario state, handoffs, safety checks, consent, scoring, storage and the trainer dashboard.

Status note: everything below is implemented and tested offline with fakes (695 tests). Brief features that are not built are listed in `docs/brief-traceability.md`. It has not been run on a live Twilio call yet. The OpenAI adapter is built and passed live API checks (decision 0014); without `DIALOGUE_PROVIDER=openai` the server uses an offline stand-in (`docs/implementation-status.md`).

## Components

```mermaid
flowchart LR
  phone[Trainee phone] --> twilio[Twilio number]
  twilio -->|POST /voice, signed| webhook[Voice webhook]
  webhook -->|TwiML: Connect + ConversationRelay| twilio
  twilio <-->|WebSocket /relay, signed| relay[Relay connection]
  twilio -->|POST /voice/action, signed| action[Connect action handler]

  subgraph CrisisLine service
    webhook
    action
    relay --> safety[Safety checks]
    relay --> consent[Consent]
    relay --> dialogue[Dialogue service]
    dialogue --> engine[Scenario engine - pure reducer]
    dialogue --> prompt[Prompt builder + output validator]
    prompt --> model[Dialogue model adapter]
    dialogue --> handoffs[Handoff controller]
    action --> handoffs
    dialogue --> transcripts[Transcript service - redaction]
    sessions[Session lifecycle] --> scoring[Deterministic scorer]
    api[Dashboard API + RBAC] --> reports[Reports]
    store[(SQLite or PostgreSQL: tenant-scoped tables)]
  end

  engine --> store
  transcripts --> store
  scoring --> store
  reports --> store
  browser[Trainer browser /dashboard] -->|Bearer token| api
```

| Layer | Folder | Notes |
|---|---|---|
| Telephony ingress | `src/voice/` | Signature checks on every Twilio request and the WebSocket upgrade; body and message size limits; call limits |
| Orchestration | `src/simulation/` | Session state machine, turn pipeline, silence and interruption handling |
| Domain (no network, injected time) | `src/scenarios/`, `src/characters/`, `src/handoffs/`, `src/scoring/`, `src/safety/`, `src/memory/`, `src/consent/` | Deterministic rules, pure reducers and scorers |
| Persistence | `src/store/` | One interface, in-memory (tests), SQLite (`node:sqlite`, default) and PostgreSQL (`pg`, `STORE=postgres`, with row-level security; decision 0013) implementations; every query filtered by tenant |
| Provider adapters | `src/adapters/` | Twilio signature validation; dialogue model (offline stand-in, or OpenAI Responses API with strict structured output, decision 0014) |
| Presentation | `src/admin/`, `src/reports/`, `public/dashboard/` | Token auth, role checks, read models, static page |

## Session state machine

```mermaid
stateDiagram-v2
  [*] --> CREATED: voice webhook
  CREATED --> ACTIVE: relay setup
  ACTIVE --> HANDOFF_PENDING: handoff authorized
  HANDOFF_PENDING --> ACTIVE: next character connected
  ACTIVE --> DISCONNECTED: socket dropped
  DISCONNECTED --> ACTIVE: reconnect in grace window
  ACTIVE --> STOPPED_BY_TRAINEE: stop phrase
  ACTIVE --> SAFETY_STOPPED: emergency indicator
  ACTIVE --> ENDED: closing, silence, max duration, model unavailable
  HANDOFF_PENDING --> ENDED: handoff failed or timed out
  DISCONNECTED --> ENDED: reconnect timeout
  STOPPED_BY_TRAINEE --> [*]
  SAFETY_STOPPED --> [*]
  ENDED --> [*]
```

Invalid transitions are rejected (`src/simulation/lifecycle.ts`). Every transition is stored with a reason and the session's correlation ID.

## One caller turn

1. Twilio sends a final `prompt` message.
2. **Safety first.** An emergency phrase stops the simulation and gives real-world guidance; a stop phrase ends it. No model call happens for these turns.
3. **Consent.** The first answer after the greeting is the transcript consent answer (DTMF 1 or 2, or voice).
4. **Deterministic shortcuts:** unintelligible speech, "repeat that", and handoff requests are handled without the model.
5. **Prompt.** The prompt is built from the persona sheet, the scenario state and only the facts the active character may state now, plus recent turns. With `PAST_CALL_MEMORY=true` (decision 0017) it also gets a short note on how the trainee's last 3 calls in the scenario went: outcomes and rubric results from stored records, never words from those calls.
6. **Model reply validation:** JSON shape, length, undisclosed facts (declared ids and leak phrases), content policy, exact repeats. Any failure gives a persona fallback line.
7. **Engine update.** Model observations become scenario signals only if the signal exists in the scenario and its quote is really in the caller's words. The engine decides transitions and disclosures.
8. **Transcript.** It is stored, redacted, only if consent was granted.
9. **Reply.** The reply is sent as one `text` message, and its latency is recorded.

**With `DIALOGUE_STREAMING=true` (decision 0016, off by default):** the model writes the structured fields first and `speech` last. Steps 6 and 9 then run per sentence:
- The fields (observations, declared facts, transition request) are checked as soon as `speech` starts. If they fail, nothing has been spoken and the caller hears a fallback line.
- Each complete sentence is checked against everything spoken before it (length, undisclosed facts, content policy, and a repeat check on the first sentence) and only then sent as a `text` message with `last: false`. A closing `text` with `last: true` ends the reply.
- If a later sentence fails, the reply stops there. The engine records only what was spoken: facts stated in the spoken part, and declared facts and transitions only when the reply completed.
- An `interrupt` cancels the model request at once (it is seen before the in-order message queue). `MODEL_TIMEOUT_MS` bounds the wait for the first sentence; `MODEL_TURN_MAX_MS` bounds the whole reply.
- Latency is measured to the first sentence sent.

## Character handoff

```mermaid
sequenceDiagram
  participant C as Caller
  participant T as Twilio
  participant S as CrisisLine
  C->>T: "Can I speak to your boss?"
  T->>S: prompt (WebSocket 1)
  S->>S: engine checks handoff rule for current stage
  S->>T: text: Mara's bridge line (not interruptible)
  S->>T: end with handoffData {v, kind, handoffId}
  T->>S: POST /voice/action (signed): SessionStatus=ended, HandoffData
  S->>S: verify handoffId matches pending handoff, complete it
  S->>T: TwiML: ConversationRelay with Dale's greeting and voice
  T->>S: setup (WebSocket 2), session ACTIVE again
  C->>T: next turn, answered by Dale
```

- A handoff happens only when a scenario rule allows it for the current stage (`scenarios/.../1.0.0.json`, `handoffs`). Otherwise the character refuses in character.
- The first connection never speaks again after the bridge line, so two characters never talk over each other.
- The new character gets its own persona sheet, the facts already said aloud in the call, and earlier turns as read-only context. It never receives the previous character's undisclosed secrets.
- A mismatched or failed callback, or no progress within `HANDOFF_TIMEOUT_MS`, ends the call with a plain message.
- Unverified until a live call: the exact callback method and status values, and whether the bridge line finishes before `end` takes effect.

## Scoring pipeline

```mermaid
flowchart LR
  tr[Consented, redacted transcript] --> ev[Evidence: trainee turns with engine turn ids]
  se[Scenario events] --> ev
  se --> sug[Model suggestions: signals on turns]
  ev --> sc[Pure scorer + rubric v1]
  sug -->|accepted only if a code predicate confirms it on that turn| sc
  sc --> rec[(Score record: turn ids, explanations, hash)]
  rec --> fb[Feedback: strengths, improvements, moments, objectives]
  tr --> fb
```

- Rubric `rubrics/negotiation-core/1.0.0.json` has five dimensions with weights and missing-evidence rules. Rules are named predicates in code.
- The same evidence and rubric version give the same result and hash, also in a separate process.
- Records hold turn ids, never transcript text. A re-score adds a record and never overwrites. Details: `docs/scoring/README.md`.

## Security and privacy controls

| Control | Where |
|---|---|
| Twilio signature on `/voice`, `/voice/action` and the WebSocket upgrade | `src/voice/webhook.ts`, `src/voice/ws.ts` |
| Tenant from the dialed number, then the call's session (calls, G10), or the token (dashboard); never from a request field | `src/tenancy/directory.ts`, `src/voice/webhook.ts`, `src/admin/auth.ts` |
| Role permissions and per-trainee scope on every API route | `src/admin/rbac.ts`, `src/admin/routes.ts` |
| Hidden facts never in prompts until authorized; model output checked again | `src/characters/prompt.ts`, `src/characters/output.ts` |
| No raw audio; transcripts only after consent, redacted, encrypted at rest (AES-256-GCM), 30-day retention | `src/memory/transcript.ts`, `src/privacy/` |
| Pseudonymous trainees (HMAC of the caller number) and deletion | `src/privacy/trainee-key.ts`, `src/privacy/retention.ts` |
| Logs scrub secrets and phone numbers, never contain caller speech, always carry a correlation ID | `src/observability/logger.ts` |
| Rate limits, concurrent call caps, 20-minute call cap, size limits | `src/voice/`, `docs/operations/observability.md` |
| Published scenarios, personas and rubrics cannot change in place | `src/scenarios/content-lock.ts`, `content.lock.json` |

Decision records: `docs/decisions/`. Verified Twilio contract details and open caveats: `docs/integration-evidence.md`.
