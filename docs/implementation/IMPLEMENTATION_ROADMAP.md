# Implementation Roadmap

Status: PROPOSED. Each phase ends with a full stop and your approval, as you required.

## 1. Gate checklist for every phase

Unit tests, integration tests, lint and type check, `npm audit` (or equivalent), secret scan, regression check of earlier phases, doc update, changed-file list, unresolved issues. Any failure marks the phase BLOCKED.

## 2. Phases

| Phase | Deliverable | Main files (proposed) | Key tests | External needs |
|---|---|---|---|---|
| 0 | Audit, roadmap, decisions (this) | `docs/implementation/*` | none | none |
| 1 | Webhook, TwiML, signed WebSocket, session lifecycle, health/ready, logging, notice text | `package.json`, `tsconfig`, `src/voice/*`, `src/config/*`, `.env.example` | bad signature rejected, setup/prompt/interrupt fixtures, echo reply as `text` with `last:true`, no secrets in logs | None for CI. Live call needs Twilio account, number, tunnel |
| 2 | Scenario schema, state machine, fact store, event timeline | `src/scenarios/*`, `src/simulation/*` | invalid transitions rejected, replay determinism | none |
| 3 | Personas, prompt builder, knowledge boundaries, validated model output, fallback | `src/characters/*` | no unauthorized fact disclosed, fallback on model error | LLM key for live only |
| 4 | Handoff controller, timeline events, timeout recovery | `src/handoffs/*` | authorized-only, no double speaker, audit event | Live Twilio to confirm AD-05 |
| 5 | Persistence, resume, retention, deletion | `src/memory/*`, migrations | isolation across sessions and tenants, delete works | none |
| 6 | Rubric, evidence validation, scorer, feedback | `src/scoring/*`, `docs/scoring/*` | determinism, evidence required, LLM suggestion rejected without evidence | none |
| 7 | Trainer dashboard and reports | `src/admin/*`, `src/reports/*`, UI | RBAC denial, data matches store | none |
| 8 | End-to-end, latency, failure recovery, rate limits | `tests/e2e/*` | provider error, WS drop, reconnect | Live Twilio and LLM, after your approval |
| 9 | Submission package | `README`, `docs/hackathon/*` | public-repo checklist | YouTube, hosted number |

## 3. Schedule risk and a proposed ordering change

If the deadline is Jan 25, 2027 (UNVERIFIED), about 27 days remain, and a live call is the judging core. Proposal for your decision: after Phase 4, run a short live-call smoke test as soon as you supply credentials, so Twilio problems surface early instead of in Phase 8. This adds no scope. It only moves the live check earlier.

## 4. Demo scenario (proposed)

"Harbor Freight Logistics" (fictional). A ransomware negotiator persona, "Mara Voss", demands payment. After the trainee asks for a supervisor or escalation, a second persona, "Dale Pruitt", enters. All names, companies, and incidents are invented.

## 5. EXT items (not started, not planned until CORE passes)

SSO and SAML/OIDC, SCORM and xAPI export, SMS or email scorecards, multilingual personas, Twilio Conversation Memory, TAC.

## 6. Known open items before Phase 1

See `docs/open-questions.md` Q1 to Q6.
