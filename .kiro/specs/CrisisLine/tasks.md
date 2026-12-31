# Tasks — SPEC APPROVED by user (2026-12-29). Assumptions Q1, Q3, Q5, Q6, Q9 still open.

Rules (from `phase-gates.md`):
- Work one phase at a time. Do not start a later phase's tasks.
- Mark `[x]` only after the task's ACs are verified and the test result is recorded in `docs/implementation/phase-reports/`.
- Every phase ends with the phase gate (task `Pn.G`) and a stop for your approval.
- "Req" cites `requirements.md` IDs. "Dep" lists tasks that must be done first.
- Default tests use fakes. Live items are marked LIVE and need your approval and credentials.

Legend for security impact: None, Low, Med, High.

## Phase 0 — Audit and spec

- [x] **P0.1** Repository audit, roadmap, decisions. Files: `docs/implementation/*`. Req: R11. Verified by: documents exist and were reviewed. Security: None.
- [x] **P0.2** Kiro spec (requirements addendum, design, tasks), steering, hooks. Files: `.kiro/specs/CrisisLine/*`, `.kiro/steering/*`, `.kiro/hooks/*`. Req: R11. Verified by: user approval, 2026-12-29. Security: None.
- [x] **P0.3** Resolve blocking questions Q1, Q3, Q5, Q6, Q9. Owner: you. Dep: P0.2.

## Phase 1 — Conversation Relay foundation (R1, R2.1, R10.1, R10.5)

Dep: P0.3. External: none for CI. LIVE smoke test needs Twilio account, number, tunnel.

- [x] **P1.1** Project scaffold: `package.json` (pinned), `tsconfig.json`, eslint, vitest, `.env.example`, `.nvmrc`. Req: R11. AC: install, lint, typecheck and an empty test pass. Verify versions against npm before pinning. Security: Low (dependency audit).
- [x] **P1.2** Config loader with schema validation. Files: `src/config/*`. Req: R1.5, R1.9. AC: missing required var fails startup. `/readyz` reflects it. Test: config tests. Security: Med (secrets handling).
- [x] **P1.3** Logger with redaction and correlation IDs. Files: `src/observability/*`. Req: R1.8, R10.1. AC: canary secret never in output. Dep: P1.1. Security: Med.
- [x] **P1.4** Message schemas for inbound and outbound Relay messages. Files: `src/voice/messages.ts`. Req: R1.6. AC: valid fixtures parse. Unknown outbound fields rejected. Unknown inbound types ignored. Dep: P1.1. Security: Med.
- [x] **P1.5** Signature validator adapter. Files: `src/adapters/twilio/signature.ts`. Req: R1.1, R1.2. AC: valid, missing, tampered cases. Dep: P1.1. Security: High. Note: the exact URL used for the computation is UNVERIFIED and is confirmed in the LIVE smoke test.
- [x] **P1.6** `/voice` webhook and TwiML builder. Files: `src/voice/webhook.ts`, `src/voice/twiml.ts`. Req: R1.1, R2.1. AC: TwiML contains notice greeting and `wss` URL. Bad signature gives 403. Dep: P1.2, P1.5. Security: High.
- [x] **P1.7** WebSocket server with signed handshake. Files: `src/voice/ws.ts`. Req: R1.2, R1.3. AC: invalid handshake refused. Dep: P1.4, P1.5. Security: High.
- [x] **P1.8** Session lifecycle and in-memory store behind the repository interface. Files: `src/simulation/lifecycle.ts`, `src/simulation/session-service.ts`, `src/simulation/relay-connection.ts`, `src/store/memory.ts`. Req: R1.3, R1.4, R1.7. AC: one session per `callSid`. Reconnect attaches. Dep: P1.7. Security: Med.
- [x] **P1.9** Echo-style reply: a fixed response sent as `text` with `last:true`. Req: R1 (acceptance in MP Phase 1). AC: FakeTransport receives a valid `text` message after a `prompt`. Dep: P1.8. Security: Low.
- [x] **P1.10** Health and readiness endpoints. Files: `src/voice/health.ts`. Req: R1.5. Dep: P1.2. Security: Low.
- [x] **P1.11** Rate limit and body size limit on webhook. Req: R10.3, R10.5. Dep: P1.6. Security: Med.
- [x] **P1.12** Integration test: webhook, WS handshake, setup, prompt, reply, close, using fakes only. Dep: P1.6 to P1.9.
- [ ] **P1.13** LIVE (needs approval): call a real number through a tunnel. Record observed behavior. Resolve signature URL caveat. Req: R1. Dep: P1.12. DEFERRED to the end of the project (decision 0002).
- [x] **P1.G** Phase gate: unit, integration, lint, typecheck, `npm audit`, secret scan, report, changed-file list. STOP. Passed on offline evidence 2026-12-29 (see docs/implementation/phase-reports/phase-1.md). Live call deferred by decision 0002.

## Phase 2 — Scenario engine (R3, R4, R7.1 partial)

Dep: Phase 1 approved.

- [x] **P2.1** Scenario schema and loader. Files: `src/scenarios/schema.ts`, `loader.ts`. Req: R3.1, R3.2. AC: invalid file gives path-level errors. Security: Low.
- [x] **P2.2** Event types and reducer. Files: `src/scenarios/reducer.ts`. Req: R3.3, R3.4, R3.5, R3.6. AC: purity and replay hash test. Property test for contradictions. Dep: P2.1.
- [x] **P2.3** Fact store with disclosure rules. Files: `src/scenarios/facts.ts`. Req: R4.1, R4.2. AC: canary hidden fact test. Dep: P2.2. Security: Med.
- [x] **P2.4** Timeline, pause, resume, restart. Req: R3.7, R3.8. Dep: P2.2.
- [x] **P2.5** Outcome definitions and learning objectives. Req: R3. Dep: P2.1.
- [x] **P2.6** Demo scenario content (fictional) in `scenarios/`, plus `docs/scenarios/`. Dep: P2.1, Q7. Security: Low (fictional content check).
- [x] **P2.7** Repository interfaces with `tenant_id` and SQLite implementation, migrations. Files: `src/store/*`. Req: R7.1, R7.3. AC: wrong-tenant read returns nothing. Dep: P2.2. Security: High.
- [x] **P2.8** Safety module: stop phrases, emergency indicators, messages. Files: `src/safety/*`. Req: R2.2, R2.3, R2.6. AC: unit tests for each path. Wire into the pipeline. Security: High.
- [x] **P2.G** Phase gate. STOP. Passed 2026-12-29 on offline evidence (docs/implementation/phase-reports/phase-2.md).

## Phase 3 — Personas and dialogue (R5)

Dep: Phase 2 approved. LIVE parts need Q2 and an LLM key.

- [x] **P3.1** Persona schema and two persona sheets. Req: R5.1, R5.7. Dep: P2.1.
- [x] **P3.2** Prompt builder with snapshot tests. Req: R5.2. Dep: P3.1, P2.3. Security: High (no hidden facts in prompt).
- [x] **P3.3** `DialogueModel` interface and `FakeDialogueModel`. Req: R5.3. Dep: P3.1.
- [x] **P3.4** Output schema and validator, including disclosure check and repeat guard. Req: R4.3, R5.3, R5.6. Dep: P3.3, P2.3. Security: High.
- [x] **P3.5** Fallback and recovery lines, model error handling. Req: R5.4. Dep: P3.4.
- [x] **P3.6** Turn pipeline wiring, session mutex, interruption truncation. Req: R5.5, R10.4. Dep: P3.4, P1.9.
- [x] **P3.7** Silence and low-confidence handling, repeat or slow-down requests. Req: R5.9, R5.10. Dep: P3.6.
- [x] **P3.8** Behavior tests: out-of-knowledge, repeat question, topic change, contradiction challenge, persona distinctness. Req: R5.7, R5.8. Dep: P3.6.
- [x] **P3.9** Real model adapter [Q2]. LIVE tests only. Adapter built and tested offline 2026-12-30 (decision 0014); live check passed 2026-12-30 with the owner's approval (`gpt-6.1-terra`, 3,666 ms, valid reply; `docs/integration-evidence.md`). Response time over many turns and a live phone call remain for P8.6. Dep: Q2, P3.4. Security: High (key handling, data sent to provider).
- [x] **P3.G** Phase gate. STOP. Passed 2026-12-29 on offline evidence with a fake model (docs/implementation/phase-reports/phase-3.md). P3.9 deferred.

## Phase 4 — Handoffs (R6)

Dep: Phase 3 approved.

- [x] **P4.1** Handoff rule schema and engine check. Req: R6.1, R6.2. Dep: P2.2.
- [x] **P4.2** Context transfer builder with canary test. Req: R6.3. Dep: P3.2. Security: High.
- [x] **P4.3** Controller, events, timeout and recovery. Req: R6.4, R6.5, R6.6. Dep: P4.1.
- [x] **P4.4** `<Connect action>` handler returning next TwiML. Req: R6.7. Dep: P4.3, P1.6. Security: High (signature, session binding).
- [ ] **P4.5** LIVE spike [Q4]: confirm the `end` plus `<Connect>` path and test whether `config` can switch voice. Record result in `docs/integration-evidence.md` and `docs/decisions/`. Dep: P4.4. DEFERRED to the end (decision 0002).
- [x] **P4.G** Phase gate. STOP. Passed 2026-12-29 on offline evidence (docs/implementation/phase-reports/phase-4.md). P4.5 deferred; AC6.7 open.

## Phase 5 — Persistence and memory (R7)

Dep: Phase 4 approved. Q5 answered.

- [x] **P5.1** Persist turns, state, disclosed facts. Req: R7.1. Dep: P2.7.
- [x] **P5.2** Resume from event log. Req: R7.2. Dep: P5.1.
- [x] **P5.3** Session summaries for long sessions. Req: R7.1. Dep: P5.1.
- [x] **P5.4** Consent capture and gate [Q5]. Req: R2.5. Dep: P5.1. Security: High.
- [x] **P5.5** Redaction in the write path, with documented limits. Req: R7.8. Security: High.
- [x] **P5.6** Retention settings, purge job, audit entries, fake-clock tests. Req: R7.4. Security: High.
- [x] **P5.7** Trainee deletion. Req: R7.5. Security: High. Service method only; HTTP route with RBAC in Phase 7.
- [x] **P5.8** Isolation tests across tenants, trainees, sessions. Req: R7.3, R7.6. Security: High.
- [x] **P5.G** Phase gate. STOP. Passed 2026-12-29 on offline evidence (docs/implementation/phase-reports/phase-5.md).

## Phase 6 — Scoring (R8)

Dep: Phase 5 approved.

- [x] **P6.1** Rubric schema and v1 rubric with docs in `docs/scoring/`. Req: R8.1.
- [x] **P6.2** Rule predicates (open question, empathy acknowledgement, unauthorized promise, and so on). Req: R8.1. Dep: P6.1.
- [x] **P6.3** Evidence validator. Req: R8.3, R8.4. Dep: P6.2. Security: Med.
- [x] **P6.4** Scorer and outcome evaluation. Req: R8.2, R8.5, R8.6, R8.8. Dep: P6.3, P2.5.
- [x] **P6.5** Feedback builder with transcript references. Req: R8.7. Dep: P6.4.
- [x] **P6.6** Score history and re-score records. Req: R8.9. Dep: P6.4, P5.1.
- [x] **P6.7** Determinism and bypass tests (LLM suggestion without evidence is rejected). Req: R8.2, R8.4.
- [x] **P6.G** Phase gate. STOP. Passed 2026-12-29 on offline evidence (docs/implementation/phase-reports/phase-6.md).

## Phase 7 — Dashboard and reporting (R9)

Dep: Phase 6 approved. Q3 answered.

- [x] **P7.1** Auth mechanism and RBAC middleware [decision 0006]. Req: R9.4, R9.5. Security: High.
- [x] **P7.2** Read API for scenarios, sessions, transcript, timeline, handoffs, scores. Req: R9.1, R9.2. Dep: P7.1.
- [x] **P7.3** Scenario versioning and publish flow. Req: R9.7. Dep: P7.1.
- [x] **P7.4** Trainee and cohort reports. Req: R9.6. Dep: P7.2.
- [x] **P7.5** UI with SIMULATION label. Req: R2.4. Dep: P7.2.
- [x] **P7.6** Reconciliation and role-denial tests. Req: R9.3, R9.4. Dep: P7.2.
- [x] **P7.G** Phase gate. STOP. Passed 2026-12-29 on offline evidence (docs/implementation/phase-reports/phase-7.md).

## Phase 8 — End-to-end and resilience (R10)

Dep: Phase 7 approved. LIVE parts need your credentials and approval.

- [x] **P8.1** Scripted end-to-end voice flows with fakes. Req: R10.4. 
- [x] **P8.2** Failure injection: model error, WS drop, duplicates, delays. Req: R10.4.
- [x] **P8.3** Latency instrumentation and measurement report with environment. Req: R10.2. Server-side only; end-to-end latency needs P8.6.
- [x] **P8.4** Rate limits, concurrency caps, abuse tests. Req: R10.3. Security: High.
- [x] **P8.5** Load test appropriate to the deployment. Report real numbers only.
- [ ] **P8.6** LIVE: full call with interruption, handoff, scoring and dashboard. Req: R1 to R9. DEFERRED to the end (decision 0002).
- [x] **P8.G** Phase gate. STOP. Passed 2026-12-29 on offline evidence (docs/implementation/phase-reports/phase-8.md). P8.6 deferred.

## Phase 9 — Submission (R12)

Dep: Phase 8 approved.

- [x] **P9.1** README, setup guide, `.env.example`, license check. Req: R12.1. LICENSE restored to the full MIT text.
- [x] **P9.2** Architecture docs and diagrams. Req: R12.2. `docs/architecture.md`.
- [x] **P9.3** Scenario and persona docs. 
- [ ] **P9.4** Demo script, timed, and video plan under three minutes. Req: R12.3. Script drafted (`docs/submission/demo-script.md`); recording needs P3.9 and a live call.
- [ ] **P9.5** Judge phone number or outbound trigger [needs your account]. Req: R12.4. BLOCKED; plan in `docs/submission/judge-access.md`.
- [ ] **P9.6** Devpost text, safety and limitations statement. Req: R12.5. Safety statement done (`docs/safety-and-limitations.md`); Devpost text drafted with placeholders for live results.
- [x] **P9.7** Public-repo checklist (secret scan on history, license, no fixtures with real data). `docs/submission/public-repo-checklist.md`.
- [ ] **P9.G** Final review. STOP. Offline items done 2026-12-29 (docs/implementation/phase-reports/phase-9.md); open until P3.9, the live tests and P9.4 to P9.6 are finished.

## Gap backlog from the brief review (approved by the owner 2026-12-30)

Source: `docs/brief-traceability.md` (2026-12-30). Owner approved all of G1 to G13 to build before the deadline (Q11). G1 to G5 done 2026-12-30 (branch feat/gaps-batch-1); G9 done 2026-12-30 (branch feat/gap-g9-encryption). Option choices: decision 0009. EXT items (SSO, SCORM/xAPI, SMS or email scorecards, audio recording) stay deferred by decision 0001.

- [x] **G1** Frequently missed rubric items in the cohort and trainee reports. Brief 4.3. Size S.
- [x] **G2** Timestamps on feedback moments (timestamped highlights). Brief 4.3. Size S.
- [x] **G3** Latency percentiles per character (NPC). Brief 6, Observability. Size S.
- [x] **G4** Per-tenant (per-token) dashboard API rate limit. Brief 6, Rate Limiting. Size S.
- [x] **G5** Alert signal for dropped calls and scoring failures. Brief 6, Observability. Size S to M.
- [x] **G6** Assign scenarios to cohorts with deadlines and completion tracking; DTMF scenario menu on the call. Brief 3, 4.4. Size L. Dep: G7.
- [x] **G7** Three more fictional scenarios with personas and rubric mapping (hostile customer, supplier crisis, internal incident command), including a legal escalation character. Brief 1, 4.1. Size L (content).
- [x] **G8** Distinct verified voice per character (new content versions; persona loader supports versioned files). Brief 1, 4.1. Size M.
- [x] **G9** Transcript encryption at rest. Brief 6, Security. Size M. Security: High.
- [x] **G10** Per-tenant settings: retention, scenarios, number-to-tenant mapping. Brief 6. Size L. Security: High.
- [x] **G11** Scenario authoring UI. Brief 3. Size L.
- [x] **G12** PostgreSQL store (only if SQLite is not acceptable). Brief 5. Size L.
- [x] **G13** Trainee PIN phone access (only if the caller-number key is not acceptable). Brief 6. Size M.

## Deployment (owner request 2026-12-30, decision 0015)

- [x] **D1** GitHub CI on every pull request and push to `main` (`.github/workflows/ci.yml`). Built 2026-12-30; first run on GitHub (PR #22) passed all three jobs 2026-12-30.
- [x] **D2** Deploy workflow to AWS with environment approval and OIDC (`deploy.yml`, `deploy/aws/*`, `Dockerfile`). Verified 2026-12-31: run 53007197512 created the stack and started the app behind Caddy (approved by the owner); run 53011126731 confirmed `https://crisisline.aerobriefs.com/readyz` ready from GitHub's runner. Two fixes on the way: failure reasons and ROLLBACK_COMPLETE recreation (PR #28), own VPC (PR #29). Security: High.
- [x] **D3** Destroy workflow with typed confirmation and final data snapshot (`destroy.yml`). Verified 2026-12-31 (run 53021033286, approved by the owner, who chose to take the stack down while waiting for the Twilio promo code): app stopped, data-disk snapshot `snap-07eff180b18e21163` completed, stack deleted, 5 app settings deleted; the site stopped answering. The final teardown still comes after judging ends on Feb 16, 2027 (Q21); before that, the stack is deployed again when the promo code arrives.

## Contest review follow-ups (2026-12-30, approved by the owner)

- [ ] **M1** Characters remember a trainee's earlier calls (Q25). APPROVED 2026-12-30 with the recommended choices: facts only (no earlier words), the last 3 calls, a setting that is off by default plus a notice sentence, words only (no effect on scenario state or scoring), trainee-linked calls only. Built and tested offline 2026-12-30 (decision 0017, `PAST_CALL_MEMORY`, off by default); live API check passed (5 of 5 first replies referred to the earlier call, all valid). Open: hear it on a live call. Security: High (privacy, AC7.6).

- [ ] **S1** Sentence-by-sentence streaming of character replies (Q22, decision 0016). APPROVED 2026-12-30. Built and tested offline 2026-12-30; live API check passed (median first sentence 2,373 ms vs 2,680 ms whole reply). Off by default. Open: a live phone call with streaming on. Security: High (changes when validated text is spoken).
- [ ] **B1** Browser calling with a judge passcode (Q23, decision 0018). APPROVED 2026-12-30. Built and tested offline 2026-12-30; off until configured. Open: Twilio API key and TwiML App (owner), then a live browser call. Plan: `docs/implementation/plans/browser-calling.md`. Security: High (public token endpoint, tenant selection for browser calls).

## Cross-phase dependencies

```
P0.3 -> Phase 1 -> Phase 2 -> Phase 3 -> Phase 4 -> Phase 5 -> Phase 6 -> Phase 7 -> Phase 8 -> Phase 9
P2.7 (store) -> P5.*, P7.*     P2.3 (facts) -> P3.2, P3.4, P4.2     P2.8 (safety) -> P3.6
P4.5 (live spike) informs AD-05    Q2 -> P3.9    Q3 -> P7.1    Q5 -> P5.4
```

## Risks by category

| Category | Risk | Related tasks |
|---|---|---|
| Security | Signature URL mismatch rejects real calls or accepts forged ones | P1.5, P1.13 |
| Security | Hidden-fact leakage through prompt or output | P3.2, P3.4, P4.2 |
| Privacy | Transcripts and consent, retention, redaction limits | P5.4 to P5.7 |
| Integration | Mid-session voice switch unverified | P4.5 |
| Integration | LLM provider and structured output syntax unverified | P3.9 |
| Deployment | Public `wss://` needed for live tests. Hosting chosen (decision 0015, EC2 behind Caddy); first deploy not yet run | P1.13, P9.5, D2 |
| Schedule | Deadline unverified (about 27 days from 2026-12-29 if Jan 25, 2027) | all |
