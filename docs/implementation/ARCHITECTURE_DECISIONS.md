# Architecture Decisions (Phase 0)

Status of every entry: **PROPOSED**. Nothing here is accepted until you approve it. Accepted decisions move to `docs/decisions/` with date and approver, per steering.

## AD-01 Backend stack: TypeScript on Node

- Context: no stack exists. Steering requires choosing one backend with a rationale.
- Options: (a) TypeScript/Node with Fastify and `ws`. (b) Python with FastAPI.
- Proposal: (a).
- Why: the OpenAI and Anthropic Relay starters are Node. Node 26 is installed. One language can serve the backend and the dashboard. `zod` gives runtime schema validation for LLM output, which the steering files require. The official `twilio` Node helper covers signature validation.
- Trade-off: Python has a Gemini starter and a simpler path if you prefer it. Switching later is expensive, so decide now.
- Consequences: the shell must use `npm.cmd` unless the execution policy changes.

## AD-02 Integration: Conversation Relay, not Media Streams, not TAC

- Proposal: Conversation Relay over a `wss://` WebSocket. Twilio does STT, TTS, turn-taking, and barge-in. We do persona, state, and scoring.
- Why: matches your prompt and the brief. No raw-audio requirement exists. TAC has no existing working integration to justify it.
- Consequences: our server must validate `X-Twilio-Signature` on the handshake and on the voice webhook.

## AD-03 Persistence: one store behind a repository interface

- Proposal: SQLite for local and demo use. Postgres-compatible SQL and a repository interface so Postgres can replace it. No Redis in CORE.
- Why: fewer moving parts for a hackathon. Redis and S3 from the brief add operations work with no CORE benefit.
- Every table carries `tenant_id` (see AD-07).
- Append-only event log: enforced in application code only. We will not call it immutable (steering rule).

## AD-04 Scenario engine as source of truth

- Proposal: scenarios are versioned JSON or YAML validated by a `zod` schema. A pure-function reducer `(state, event) -> state` handles transitions. Every transition records its reason.
- Why: gives reproducible results for identical event sequences (Phase 2 acceptance).
- The LLM never mutates state. It returns a typed proposal (dialogue text plus optional observations). The engine accepts or rejects it.

## AD-05 Handoff: end session, open a new one

- Proposal: on an authorized handoff the orchestrator sends `end` with `handoffData`. The `<Connect action>` URL then returns new TwiML with a `<ConversationRelay>` configured for the next character's voice. Shared state lives in our store, keyed by call ID.
- Why: this is the documented return path (`end` with `handoffData`). It avoids relying on a mid-session voice switch we have not verified.
- Open: whether `config` can switch the voice within one session (Q4). A Phase 4 spike decides. If it works, it is simpler and avoids a gap in audio.
- Risk: a brief audio gap while the new session connects. Mitigate with a bridging line spoken before `end`.

## AD-06 LLM boundary

- Proposal: a `DialogueModel` interface with a real adapter and a fake adapter. CI uses only the fake.
- Output schema: `{ speech: string, observations: Observation[], requestedAction?: ... }`, validated by `zod`. Invalid or disallowed output falls back to a safe in-character line.
- Provider choice is open (Q2).

## AD-07 Tenancy

- Proposal: `tenant_id` on every row and every repository method. The tenant comes from the authenticated principal or the called phone number mapping, never from client input.
- Scope: CORE has one seeded tenant. SSO, SAML, and multi-tenant admin UI are EXT.
- Needs your approval (Q3).

## AD-08 Scoring

- Proposal: a rubric is versioned data. Rules are deterministic predicates over validated evidence items (for example, "utterance ends with `?` and starts with what/how"). The LLM may suggest candidate evidence. The scorer accepts it only if it points to a real transcript turn and matches a rule.
- Missing evidence gives "not demonstrated", never a guessed score.

## AD-09 Safety layer runs before the LLM

- Proposal: a deterministic check on each trainee turn for stop phrases and real-emergency indicators. On a hit, end the fiction and read the emergency-services message. This check does not depend on the model.
- Limit: keyword matching will miss cases. Document it as a limitation, and do not claim it detects emergencies.

## AD-10 Recording and consent

- Proposal: Phase 1 plays the simulation and training-only notice. We do not store raw audio in CORE. Transcripts are stored with a retention setting. Consent capture and PII scrubbing arrive with persistence (Phase 5).
- Needs your approval (Q5).
