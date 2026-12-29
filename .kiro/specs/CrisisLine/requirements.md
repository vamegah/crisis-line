# CrisisLine — Voice-First NPC for High-Stakes Negotiation & Crisis Simulation Training — Source Requirements

🎭 Track 2: CrisisLine — Voice-First NPC for High-Stakes Negotiation & Crisis Simulation Training
1. Executive Summary
CrisisLine is a voice-first simulation training platform where corporate teams practice high-stakes negotiations and crisis response by calling a phone number and interacting with AI-driven non-player characters (NPCs). Scenarios include ransomware negotiation with a cybercriminal, de-escalation of a hostile customer, supplier crisis communication, and internal incident command. Each NPC has a distinct personality, voice, hidden agenda, and dynamic reaction model. The platform records the session, scores the trainee on negotiation frameworks (e.g., tactical empathy, calibrated questions), and provides a trainer dashboard for cohort management and analytics.

This is Track 2 done as an enterprise learning product, not a novelty game. The "NPC" is the training medium; the enterprise value is scalable, repeatable, measurable crisis-rehearsal without hiring actors or scheduling role-play sessions.

2. Problem & Opportunity
Corporate crisis negotiation training is expensive, inconsistent, and hard to scale. Professional role-play actors cost thousands per day; scheduling across global teams is a logistical nightmare; and there is no standardized scoring. Generic e-learning modules are passive and fail to build under-pressure verbal reflexes. CrisisLine turns any phone into a psychologically realistic simulation powered by an LLM-backed NPC, with enterprise features for tracking, compliance, and content governance.

The Twilio Voice AI Hackathon Track 2 explicitly welcomes "a persona, character, or fictional entity that comes to life over a real-time phone call" — CrisisLine satisfies that while wrapping it in a training-ops product that L&D and security teams would actually buy.

3. Target Users & Personas
Persona	Role	Pain Point	How CrisisLine Helps
Trainee (Jordan)	Incident response analyst	Has read the playbook but has never practiced under pressure.	Calls a number, gets a realistic 15-minute ransomware negotiation, receives a scorecard.
Trainer (Sam)	L&D / security training lead	Cannot scale role-play; no visibility into who is struggling.	Assigns scenarios, reviews transcripts and scores, identifies weak spots.
Program Admin (Taylor)	Enterprise security / compliance	Needs SSO, audit logs, content versioning.	Manages tenant config, SCORM/xAPI export, and data retention.
Scenario Author (Chris)	Subject-matter expert	Wants to create new NPC personas without writing code.	Uses a prompt/character config interface to define traits, secrets, and branching triggers.
4. Core Features (Beyond MVP)
4.1 Multi-Persona NPC Engine

Each scenario defines one or more NPCs with personality traits, secret information, emotional triggers, and negotiation levers. The LLM system prompt is assembled from structured character sheets, not free-form prose, so behavior is reproducible and auditable.

Voice selection per NPC (e.g., ElevenLabs or Twilio TTS voices) to create distinct, memorable characters.

Mid-call character handoff: the trainee can request to "speak to the supervisor" or "escalate to legal," and the call seamlessly transfers to a second NPC session with context carryover. This is a known Track 2 differentiator — demonstrated by prior hackathon projects that use <Connect action> handoffs between character sessions.

4.2 Dynamic Scenario State & Branching

The NPC tracks hidden state variables (e.g., "ransom demand met," "trainee has established rapport," "time pressure increased") and adjusts behavior accordingly.

Consequence narration: if the trainee makes a poor move (e.g., insults the hostage-taker), the NPC reacts visibly and the state degrades, creating a realistic feedback loop.

4.3 Real-Time Scoring & Post-Call Scorecard

A deterministic scoring engine (not the LLM alone) evaluates the transcript against a rubric: did the trainee use open-ended questions? Did they acknowledge emotion? Did they avoid making unauthorized promises?

Post-call, the trainee receives a structured scorecard via SMS or email, with timestamped highlights and coaching recommendations.

Trainers see aggregate dashboards: completion rates, average scores by scenario, and frequently missed rubric items.

4.4 Enterprise Training Ops

Cohort management: assign scenarios to teams, set deadlines, track completion.

SCORM/xAPI export: integrate scores and completion data into existing LMS platforms (Cornerstone, Docebo, Moodle).

Content versioning: scenario authors can publish new NPC versions; historical sessions remain linked to the version used, so audits are reproducible.

SSO + RBAC: admins, trainers, and trainees have separate permissions; trainee data is isolated per tenant.

4.5 Session Recording & Compliance

Recording disclosure at the start of every call ("This simulation is recorded for training purposes…") — mandatory for GDPR/CCPA compliance and for psychological safety.

Transcript redaction: PII patterns (names, emails, phone numbers) are scrubbed from transcripts before storage; raw audio retention is configurable per tenant.

Consent capture: trainees must acknowledge recording consent before the simulation begins; consent evidence is stored in the audit log.

5. Technical Architecture
text
[Trainee Phone] ──► [Twilio Number] ──► [Conversation Relay]
                                              │
                                              ▼
                                    [NPC Orchestrator (FastAPI/Node.js)]
                                              │
                        ┌─────────────────────┼─────────────────────┐
                        ▼                     ▼                     ▼
              [Character State Store]   [LLM (Claude/OpenAI)]   [Scoring Engine]
              (Redis + PostgreSQL)       (tool-calling)          (deterministic rubric)
                        │                     │                     │
                        └─────────────────────┼─────────────────────┘
                                              ▼
                                    [Session & Audit Store]
                                    (PostgreSQL + S3, append-only)
                                              │
                                              ▼
                                    [Trainer Dashboard] (SSO, RBAC, analytics)
Why Conversation Relay is the right choice here: CrisisLine needs fine-grained control over turn-taking and interruption because the NPC's realism depends on reacting naturally when the trainee interrupts, hesitates, or changes tone. Conversation Relay exposes interruptSensitivity (high/medium/low) and turnMinSilence tuning, and supports ignoreBackchannel to prevent "mm-hmm" from cutting the NPC off — critical for a psychologically believable character. It also handles STT/TTS so the team focuses on the character engine and scoring, not raw audio plumbing.

Mid-call handoff pattern: When the trainee says "let me speak to your manager," the orchestrator ends the current Conversation Relay session and initiates a new one with the next NPC, passing the character state via the <Connect action> callback. This creates a seamless multi-character experience without dropping the call.

6. Enterprise-Grade Requirements (Day 1)
Category	Requirement	Rationale
Multi-tenancy	Each enterprise customer is a tenant with isolated scenarios, trainee data, and API keys; shared infrastructure with row-level security	Training data and performance scores are sensitive; isolation is non-negotiable.
RBAC	Roles: Trainee (call + view own scores), Trainer (assign + view cohort), Scenario Author (create/edit NPCs), Tenant Admin (config + SSO + retention)	Mirrors real enterprise L&D org structures.
SSO	SAML/OIDC integration for the dashboard; phone access uses trainee-specific PIN or employee ID	Enterprise procurement requires SSO.
Recording Consent	Mandatory verbal disclosure + DTMF/voice acknowledgment before recording starts; consent event written to audit log	GDPR/CCPA compliance; ethical obligation for simulated high-stress scenarios.
Data Retention	Configurable per tenant: raw audio (e.g., 30 days), transcripts (e.g., 1 year), scores (e.g., 3 years); purge job with audit trail	Different industries have different retention mandates.
Scoring Integrity	Deterministic rubric engine (not LLM-judged) with versioned rubrics; scores are reproducible for audit	Training scores may be used for compliance certification; they cannot be non-deterministic.
Observability	Call lifecycle traces, latency percentiles per NPC, interruption rate, completion rate; alerting on dropped calls or scoring failures	Ops teams need to know if the simulation is degrading.
Content Governance	Scenario versioning, staging → production promotion, rollback capability; no live edits to production NPCs	Prevents a bad prompt change from ruining a cohort's training session.
Security	Webhook signature validation, encrypted transcript storage, PII redaction before persistence, secrets in vault	Same enterprise security baseline as Track 1.
Rate Limiting	Per-trainee concurrent call limits, per-tenant API rate limits, abuse detection	Prevents toll fraud and noisy-neighbor problems.
7. Mapping to Hackathon Judging Criteria
Criterion	How CrisisLine Satisfies It
Technological Implementation	Conversation Relay with tuned interruption sensitivity, multi-character handoff via <Connect action>, deterministic scoring engine + LLM hybrid, non-trivial state machine for scenario branching.
Design	NPCs feel like real characters: distinct voices, emotional reactions, natural turn-taking, graceful handling of silence and barge-in. The "call-back" factor is built into the training loop — trainees want to retry to improve their score.
Potential Impact	Solves a real enterprise L&D problem (scalable crisis rehearsal) with measurable outcomes; the demo can show a trainee completing a simulation and receiving a scorecard within minutes.
Innovation	Track 2 is often treated as a game jam; CrisisLine treats it as enterprise training infrastructure — character sheets, rubric scoring, SCORM export, consent capture. This stands apart from novelty NPC demos.
Presentation	Demo video opens with a live call in the first 10 seconds (trainee vs. ransomware NPC), then cuts to the scorecard and trainer dashboard — clear end-to-end narrative.
8. Submission Checklist (Hackathon Requirements)
✅ Working voice agent with Conversation Relay + LLM backend

✅ Text description explaining the training use case, NPC mechanics, and Twilio integration

✅ Public open-source repo with license visible at top

✅ Demo video under 3 minutes, live call in first 10–15 seconds

✅ Phone number for judges to dial (scenario assignment can be triggered by a simple IVR or webhook)

✅ Architecture write-up (strongly recommended: shows the multi-character handoff and scoring pipeline)

✅ English-language materials

---

# Shared project comparison and judging context

🏆 How Both Projects Maximize Winning Potential
Judging Dimension	SentinelVoice (Track 1)	CrisisLine (Track 2)
Non-trivial code	Multi-tenant TAC routing, rules-engine override of LLM output, idempotent ticketing	Stateful NPC engine, mid-call character handoff, deterministic rubric scoring
Real-time speech quality	Tuned turnMinSilence + interruptSensitivity for noisy field environments	ignoreBackchannel to prevent "mm-hmm" from breaking character; high interrupt sensitivity for realistic barge-in
Enterprise readiness	Audit immutability, data residency, RBAC, SSO, SLOs	Consent capture, PII redaction, SCORM/xAPI, content versioning
Demo hook (first 10s)	Worker reports a near-miss → compliance dashboard updates live	Trainee negotiates with a ransomware NPC → scorecard appears
Memorability	"The hotline that turns a phone call into an auditable compliance record"	"The NPC that trains your team to survive a crisis"
Both projects are deliberately enterprise-grade from day one because the hackathon judges explicitly reward Potential Impact and Innovation — and enterprise buyers are the ultimate validation that a voice agent is more than a technical proof of concept. The requirement documents above give you a concrete, buildable specification that goes far beyond MVP, while remaining achievable within the hackathon's submission window (December 1, 2026 – January 25, 2027).

---

# Derived Requirements (Kiro spec, APPROVED by user 2026-12-29; assumptions A1-A3 pending Q1, Q3, Q5)

Everything above this line is the preserved source brief and is unchanged. Everything below is derived from the brief and the user's master prompt (cited as **MP §n**; the master prompt is not stored in the repository). Brief sections are cited as **Brief §n**.

Status: awaiting your review. Requirements that depend on an unanswered question are marked `[Qn]` (see `docs/open-questions.md`).

## Scope and assumptions

| ID | Assumption | Depends on |
|---|---|---|
| A1 | Backend is TypeScript on Node. | Q1 |
| A2 | `tenant_id` is in every row and repository call in CORE, with one seeded tenant. SSO/SAML/OIDC, SCORM/xAPI, SMS/email scorecards are EXT. | Q3, Q5 |
| A3 | No raw audio is stored in CORE. | Q5 |
| A4 | All scenarios, people, companies and numbers are fictional. | MP §1 |

CORE phases are Phase 1 to Phase 8 (MP §13). Phase 9 is submission packaging. EXT is not started until CORE passes.

## Requirements

Each acceptance criterion (AC) is a pass/fail check that an automated test or a named manual check can verify. "Fake" means a local test double. No default test calls Twilio or an LLM.

### R1 Voice ingress and session lifecycle (MP §13 Phase 1; Brief §5)

- AC1.1 `POST /voice` with a valid `X-Twilio-Signature` returns 200 and TwiML containing `<Connect><ConversationRelay url="wss://...">`. A missing or invalid signature returns 403 and no TwiML.
- AC1.2 A WebSocket handshake with a missing or invalid `X-Twilio-Signature` is refused before upgrade.
- AC1.3 A `setup` message creates exactly one session record (`status=active`, `correlationId`, `callSid`). A close event sets `status=ended` with a reason code.
- AC1.4 A duplicate webhook or duplicate `setup` for the same `callSid` does not create a second session.
- AC1.5 `GET /healthz` returns 200 while the process runs. `GET /readyz` returns 503 when required config or the store is unavailable, and 200 otherwise.
- AC1.6 Every outbound message validates against a local schema for `text`, `end`, `config`. A message with an unknown field is rejected locally and never sent.
- AC1.7 With `applicationReconnect` enabled, a `setup` with `connectionType=reconnect` attaches to the existing session and does not replay the greeting.
- AC1.8 A canary secret placed in the environment never appears in captured logs, in any test.
- AC1.9 The voice of each character and the interruption settings (`interruptSensitivity`, `ignoreBackchannel`, `turnMinSilence`) come from configuration, with values confirmed against docs before use.

### R2 Safety, disclosure and consent (MP §12; Brief §4.5)

- AC2.1 The first spoken output of every session contains the simulation and training-only notice. A test asserts the notice text.
- AC2.2 A trainee stop phrase ends the scenario within one turn (`end` sent, session `status=stopped_by_trainee`).
- AC2.3 A real-emergency indicator ends the fiction within one turn, speaks a message directing the caller to local emergency services, sets `status=safety_stopped`, and does not call the model for that turn.
- AC2.4 Every dashboard view and report shows a visible SIMULATION label.
- AC2.5 [Q5] Transcript persistence starts only after a consent acknowledgment (DTMF or voice) is recorded in the audit log. Without consent, no transcript is persisted.
- AC2.6 The safety check is a deterministic function with unit tests. Its known limits are documented in `docs/safety/`.

### R3 Scenario engine and state machine (MP §5; Brief §4.2)

- AC3.1 A scenario file is validated by a schema. An invalid file fails with a path-level error for each problem.
- AC3.2 Scenarios carry `id` and semantic `version`. A session stores the `id` and `version` it started with, and a later publish does not change it.
- AC3.3 The reducer `(state, event) -> state` is pure. Replaying the same event log twice yields an identical state hash.
- AC3.4 A transition not defined for the current state is rejected, state is unchanged, and a rejection event is logged.
- AC3.5 Each accepted transition records `from`, `to`, `reason`, `triggeringEventId`, and timestamp.
- AC3.6 Contradictory states are impossible: setting an outcome while the state is not terminal is rejected (property test).
- AC3.7 Pause, resume and controlled restart are supported and each produces a timeline event.
- AC3.8 The timeline is ordered and complete: event sequence numbers have no gaps.

### R4 Fact store and disclosure control (MP §5, §6)

- AC4.1 Each fact has `visibility` (`known`, `hidden`) and an optional disclosure condition. Hidden facts do not appear in any prompt, model input or spoken output until the engine marks them disclosed. A canary hidden fact verifies this.
- AC4.2 Disclosure is recorded as an event with the evidence turn.
- AC4.3 A model response that states an undisclosed fact is rejected and replaced by the fallback line.

### R5 NPC personas and dialogue (MP §6; Brief §4.1)

- AC5.1 A persona sheet schema covers name, voice config, traits, motivations, concerns, knowledge boundary, constraints, initial trust, and disclosable facts.
- AC5.2 The system prompt is assembled from the structured sheet and current engine state, and a snapshot test pins the output.
- AC5.3 Model output must match a typed schema. Invalid output triggers a fallback in-character line within the same turn.
- AC5.4 A model error or timeout (fake) yields a fallback line, the session continues, and an error event is logged.
- AC5.5 On an `interrupt` message, the stored NPC utterance is truncated to `utteranceUntilInterrupt`.
- AC5.6 The same NPC line is not emitted twice in a row (repeat guard test).
- AC5.7 At least two personas exist with different voice settings and different knowledge boundaries.
- AC5.8 Out-of-knowledge questions, repeated questions, topic changes and contradiction challenges each have a test with the fake model and expected engine events.
- AC5.9 Silence handling: a configurable silence timeout produces a prompt line, then a graceful end after a configured number of repeats.
- AC5.10 Low-confidence or unintelligible input produces a clarification request, not a state change.

### R6 Character handoffs (MP §7; Brief §4.1)

- AC6.1 A handoff happens only when an engine rule authorizes it for the current state and target.
- AC6.2 An unauthorized request ("let me speak to legal" when not allowed) is refused in character and logged.
- AC6.3 The target persona receives shared scenario facts and its own sheet, and never the previous persona's private instructions (test with a canary).
- AC6.4 Only one character is active at any time. A test with the fake transport asserts no overlapping `text` streams from two characters.
- AC6.5 The handoff writes `requested`, `authorized`, `completed` or `failed` events with correlation ID.
- AC6.6 Handoff timeout triggers recovery: the original character resumes or the session ends with a defined reason.
- AC6.7 [Q4] The mechanism (`end` plus new `<Connect>`, or in-session voice change) is chosen after a live spike and recorded in `docs/decisions/`.

### R7 Memory, persistence and retention (MP §8; Brief §6)

- AC7.1 Conversation history, scenario state, NPC state, disclosed facts, decisions and handoffs persist per session.
- AC7.2 A resumed session reproduces the same state hash as before the interruption.
- AC7.3 A repository call with the wrong `tenant_id` or session ID returns nothing (isolation test across two tenants and two trainees).
- AC7.4 Retention periods are configurable per tenant. A purge job deletes expired records and writes an audit entry. A test uses a fake clock.
- AC7.5 Trainee deletion removes the trainee's sessions and transcripts, and leaves an audit entry without personal content.
- AC7.6 Cross-session memory is off by default and requires explicit authorization.
- AC7.7 The audit log is described as append-only at application level. It is not called immutable (steering rule).
- AC7.8 Redaction of phone-number, email and name patterns runs before persistence. Known limits are documented.

### R8 Deterministic scoring and feedback (MP §10; Brief §4.3)

- AC8.1 Rubrics are versioned data. Each dimension defines behavior, evidence required, scale, weight, missing-evidence rule, and examples.
- AC8.2 The same evidence set and rubric version produce the same score on repeated runs and across processes.
- AC8.3 Every score item references one or more transcript turn IDs that exist in the session.
- AC8.4 Model-suggested evidence is accepted only if it references an existing turn and satisfies a rule predicate. A suggestion that fails is recorded as rejected.
- AC8.5 Missing evidence yields `not_demonstrated` with an explanation. No score is invented.
- AC8.6 Each result includes rubric version, score, evidence references, explanation, scenario outcome and calculation timestamp.
- AC8.7 Feedback lists strengths, improvements, supporting transcript moments, and achieved learning objectives.
- AC8.8 No output claims to detect the trainee's mental state or personality.
- AC8.9 Score history is kept per trainee and session, and a re-score creates a new record without overwriting the old one.

### R9 Dashboard, reporting and access control (MP §11; Brief §4.4)

- AC9.1 Trainers can list scenarios and sessions, and open a session to see transcript, timeline, handoffs, scores and feedback.
- AC9.2 The session view shows the scenario version used.
- AC9.3 Dashboard figures equal values recomputed from the store (reconciliation test).
- AC9.4 Roles are Trainee (own results), Trainer (cohort), Scenario Author, Tenant Admin. Server-side checks deny every action outside the role. Each role has a denial test.
- AC9.5 The tenant is derived from the authenticated principal. A client-supplied tenant ID is ignored (test).
- AC9.6 Cohort report shows completion rate and average score per scenario.
- AC9.7 Scenario edits create a new version. Production versions are not edited in place.

### R10 Resilience, observability and abuse prevention (Brief §6; MP §9, §15)

- AC10.1 Each request, event and log line carries a correlation ID.
- AC10.2 Per-turn latency (final prompt received to first `text` token sent) is measured and exposed. Reports state the test environment. No figures are reported without a measurement.
- AC10.3 Rate limits cap concurrent sessions per caller and per tenant. Exceeding them is rejected with a defined response.
- AC10.4 A Twilio WebSocket drop, a model error, a duplicate event and a delayed event each have a test with expected outcomes.
- AC10.5 Request bodies are size-limited and validated at the boundary.

### R11 Quality gates (MP §2.2, §15; Kiro instructions §2)

- AC11.1 Each phase ends with unit tests, integration tests, lint, type check, dependency audit, and secret scan, with actual results recorded in the phase report.
- AC11.2 CI and local default test runs make no network calls to Twilio or an LLM.
- AC11.3 A task is marked complete in `tasks.md` only after its ACs are verified.
- AC11.4 No test is weakened, skipped or deleted to pass a gate.

### R12 Hackathon submission (Brief §8; MP §14)

- AC12.1 Public repository with visible license, README and setup guide.
- AC12.2 Architecture write-up with diagram, handoff and scoring pipeline.
- AC12.3 Demo video under three minutes with a live call in the first 10 to 15 seconds. This is verified manually.
- AC12.4 A phone number for judges or a documented outbound-call trigger. [needs your Twilio account]
- AC12.5 Safety and limitations statement.
- AC12.6 English-language materials.

### R13 Deferred enterprise items (EXT, not started)

SSO (SAML/OIDC), SCORM/xAPI export, SMS or email scorecards, per-tenant admin UI, ElevenLabs voice tuning beyond configuration, Twilio Conversation Memory, TAC. Each needs your approval before scheduling.

## Non-goals

- Not an emergency hotline, clinical or crisis-intervention service.
- No real incident data, real names or real phone numbers in fixtures or scenarios.
- No Media Streams or raw-audio pipeline.
- No claim of legal or regulatory compliance (GDPR, CCPA) from feature presence.
