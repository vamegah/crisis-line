# Brief traceability and gap analysis

Checked 2026-12-30 against the project brief (preserved in `.kiro/specs/CrisisLine/requirements.md`) and the code on `main` at `75f35a0`.

| Status | Meaning |
|---|---|
| **Built** | Implemented and covered by offline tests |
| **Partial** | Part of the requirement is built; the rest is a gap |
| **Gap** | Not built and in CORE scope. The ID refers to the gap backlog in `.kiro/specs/CrisisLine/tasks.md` |
| **Blocked** | Built behind an interface or planned, but waits on credentials (decision 0002) |
| **Deferred (EXT)** | Out of CORE scope by an owner decision; not started |
| **Different by decision** | Built in a different way, with the decision cited |

## 1. Executive summary

| Brief item | Status | Evidence or gap |
|---|---|---|
| Call a phone number, talk to AI NPCs | Built, Blocked for LLM | Conversation Relay webhook and WebSocket; the LLM adapter waits on a key (P3.9) |
| Scenarios: ransomware, hostile customer, supplier crisis, internal incident command | Built | `harbor-freight-ransomware`, `cobalt-ridge-billing-dispute`, `brightline-contaminated-batch`, `kestrel-lane-outage-bridge`, each with its own rubric (G7). The three new ones are not reachable by phone until the scenario menu (G6) |
| Each NPC: distinct personality | Built | Persona sheets `characters/*.json` |
| Each NPC: distinct voice | Built | Scenario 1.1.0: Mara `en-US-Neural2-F`, Dale `en-US-Neural2-D` (G8); unverified on a live call |
| Hidden agenda, dynamic reaction model | Built | Hidden facts with disclosure rules; trust and tension rules; transitions |
| Records the session | Different by decision | Transcript only, with consent; no audio (decision 0001, Q5) |
| Scores on negotiation frameworks | Built | Rubric v1: empathy, calibrated questions, verification, promises, time |
| Trainer dashboard: cohort management and analytics | Partial | Dashboard and cohort reports built, including missed rubric items (G1, done); scenario assignments with completion (G6, done); cohorts themselves are still managed through the CLI |

## 3. Personas

| Persona need | Status | Evidence or gap |
|---|---|---|
| Trainee: realistic 15-minute negotiation | Built, Blocked for LLM | 20-minute cap; realism needs the model |
| Trainee: receives a scorecard | Partial | Score and feedback in the dashboard (Trainee role sees own). SMS or email: Deferred (EXT, Q5) |
| Trainer: assigns scenarios | Built | `POST /api/assignments` and the dashboard Assignments view (G6, decision 0010) |
| Trainer: reviews transcripts and scores, sees who struggles | Built | Session view, trainee and cohort reports, frequently missed rubric items (G1) |
| Program Admin: SSO | Deferred (EXT) | Decision 0001 (Q3) |
| Program Admin: audit logs | Built | `GET /api/audit` |
| Program Admin: content versioning | Built | `content.lock.json`, sessions pinned to scenario version |
| Program Admin: SCORM/xAPI export | Deferred (EXT) | Decision 0001 (Q3) |
| Program Admin: data retention | Built | Per-tenant retention days with environment defaults, set with the CLI (G10, decision 0011) |
| Scenario Author: create NPCs without code | Built | Dashboard drafts: persona form, scenario and rubric JSON, checked on every save; CLI export, then publish and commit (G11, decision 0012). Scenario branching is still edited as JSON |

## 4.1 Multi-persona NPC engine

| Brief item | Status | Evidence or gap |
|---|---|---|
| NPCs with traits, secrets, triggers, levers | Built | Persona sheets and scenario facts, rules, signals |
| System prompt from structured sheets, reproducible | Built | `src/characters/prompt.ts` (deterministic, tested) |
| Voice per NPC (ElevenLabs or Twilio TTS) | Built | Per-persona voice settings, set in scenario 1.1.0 with Google voices (G8). ElevenLabs is supported by configuration |
| Mid-call handoff with context carryover via `<Connect action>` | Built, Blocked live | `src/handoffs/`; live spike P4.5 |
| "Speak to the supervisor" | Built | Request detection |
| "Escalate to legal" | Built | Legal targets in `src/handoffs/request.ts` ("escalate this to legal", "your lawyer"); Helena Cruz, legal counsel in the supplier crisis scenario (G7) |

## 4.2 Dynamic scenario state and branching

| Brief item | Status | Evidence |
|---|---|---|
| Hidden state variables that change behavior | Built | Variables, rules, transitions; state in the prompt |
| Consequence narration: poor move degrades state | Built | `hostility-escalates` rule; talks collapse at tension 10. How visibly the NPC reacts depends on the model (Blocked) |

## 4.3 Scoring and scorecard

| Brief item | Status | Evidence or gap |
|---|---|---|
| Deterministic rubric engine, not the LLM | Built | `src/scoring/`; determinism tested across processes |
| Real-time scoring | Different | Scored when the call ends (decision 0005). No in-call scoring |
| Post-call scorecard via SMS or email | Deferred (EXT) | Decision 0001 (Q5) |
| Timestamped highlights | Built | Moments carry the turn id, time and seconds since the call started (G2) |
| Coaching recommendations | Built | Rubric improvement lines |
| Aggregate: completion rate, average score by scenario | Built | Cohort report (reconciliation-tested) |
| Aggregate: frequently missed rubric items | Built | `missedItems` in cohort and trainee reports (G1) |

## 4.4 Enterprise training ops

| Brief item | Status | Evidence or gap |
|---|---|---|
| Cohorts | Built | Cohorts and members (CLI) |
| Assign scenarios to teams, deadlines, completion tracking | Built | Assignments per cohort with a deadline, completion worked out from sessions with an outcome; key-press scenario menu on the call; a single open assignment skips the menu (G6, decision 0010). Phone flow unverified until a live call |
| SCORM/xAPI export | Deferred (EXT) | Q3 |
| Content versioning; sessions linked to the version used | Built | Content lock; `scenario_version` on every session |
| SSO | Deferred (EXT) | Q3 |
| RBAC, tenant isolation | Built | Role matrix with denial tests; tenant-scoped queries |

## 4.5 Recording and compliance

| Brief item | Status | Evidence |
|---|---|---|
| Disclosure at the start of every call | Built | Training notice plus consent question, which says the trainer can review the transcript |
| Transcript PII redaction before storage | Built | `src/privacy/redact.ts`; limits documented |
| Raw audio retention per tenant | Different by decision | No audio stored (Q5) |
| Consent before the simulation; evidence in the audit log | Built | DTMF or voice; `consents` and `audit_log` |

## 5. Technical architecture

| Brief item | Status | Note |
|---|---|---|
| Conversation Relay | Built | |
| Orchestrator: FastAPI or Node.js | Built | Node.js and TypeScript (decision 0001) |
| LLM: Claude or OpenAI, tool calling | Built | OpenAI Responses API with strict JSON-schema output, `gpt-6.1-terra` (decision 0014); tested offline and one live check passed (3.7 s, valid reply); no tool calling (the engine decides actions) |
| Redis and PostgreSQL state store | Partial | PostgreSQL store with row-level security behind `STORE=postgres` (G12, decision 0013); SQLite stays the default. No Redis: call slots and rate limits stay in memory, single process |
| PostgreSQL and S3 append-only session and audit store | Partial | SQLite or PostgreSQL (G12); append-only by application convention, not immutable (AC7.7). No S3 |
| Dashboard with SSO, RBAC, analytics | Partial | RBAC and analytics built; SSO Deferred (EXT) |
| interruptSensitivity, turnMinSilence, ignoreBackchannel tuning | Built | `CR_INTERRUPT_SENSITIVITY`, `CR_TURN_MIN_SILENCE_MS`, `CR_IGNORE_BACKCHANNEL`; values to tune on a live call |
| Handoff via `end` and `<Connect action>` | Built, Blocked live | |

## 6. Enterprise-grade requirements

| Category | Status | Evidence or gap |
|---|---|---|
| Multi-tenancy: tenant id on every row, isolated data | Built | Isolation tests on both stores |
| Multi-tenancy: tenant-specific scenarios and API keys; row-level security | Partial | Built (G10, decision 0011): dialed number maps to a tenant; per-tenant scenario menu that also limits assignments; per-tenant settings. Database row-level security on PostgreSQL (G12, decision 0013); SQLite relies on application queries. Not built: per-tenant API keys (dashboard tokens are per user and tenant), separate Twilio accounts |
| RBAC: Trainee call and own scores | Built | |
| RBAC: Trainer assign and view cohort | Built | View and assign, own cohorts only (G6) |
| RBAC: Scenario Author create and edit NPCs | Built | Drafts API (`drafts.read`, `drafts.write`) for Scenario Authors and Tenant Admins, per tenant (G11) |
| RBAC: Tenant Admin config, SSO, retention | Partial | Deletion, audit and read-only tenant settings (`GET /api/tenant`) via API; settings and retention set with the CLI (G10); SSO EXT |
| SSO (SAML/OIDC) | Deferred (EXT) | |
| Phone access by trainee PIN or employee id | Built | Optional 8-digit PIN (4-digit code plus scrypt-hashed 4-digit PIN), off by default, ahead of the caller-number key (G13, decision 0010). Unverified until a live call |
| Recording consent: disclosure, DTMF or voice, audit log | Built | |
| Retention per tenant: audio, transcripts, scores; purge with audit | Built | Transcripts 30 days, scores 365 days, audit 90 days by default, per tenant with the CLI (G10), purge audited per tenant; no audio (Q5). The brief's examples (transcripts 1 year, scores 3 years) are reachable through configuration |
| Scoring integrity: deterministic, versioned rubrics, reproducible | Built | |
| Observability: lifecycle traces | Built | Lifecycle events and correlation IDs |
| Observability: latency percentiles per NPC | Built | Per turn kind and per character (G3) |
| Observability: interruption rate, completion rate | Built | Counters and cohort report |
| Observability: alerting on dropped calls or scoring failures | Built (log-based) | `ALERT` log lines, counters and recent alerts in `/api/metrics` (G5). Paging is a log-pipeline rule |
| Content governance: versioning, no live edits | Built | Content lock |
| Content governance: staging to production promotion, rollback | Partial | Draft (unlocked) and published versions; `DEFAULT_SCENARIO_VERSION` can point back to an older published version. No staging environment or promotion command beyond `publish` |
| Security: webhook signatures | Built | |
| Security: encrypted transcript storage | Built | AES-256-GCM on transcript text and summaries, bound to tenant and session, key rotation (G9) |
| Security: PII redaction before persistence | Built | |
| Security: secrets in a vault | Different | Environment variables, never in code or logs. A vault depends on the hosting platform |
| Rate limiting: per-trainee concurrent calls | Built | 1 per caller |
| Rate limiting: per-tenant API limits | Built | Per IP and per tenant (G4) |
| Abuse detection | Partial | Rate limits, concurrent call caps, 20-minute cap; no anomaly detection |

## 7. Judging criteria claims

| Claim in the brief | Can be shown today? |
|---|---|
| Tuned interruption sensitivity | Configurable; tuning needs a live call |
| Multi-character handoff | Yes (offline); live Blocked |
| Deterministic scoring plus LLM hybrid | Scoring yes; LLM Blocked |
| Non-trivial state machine | Yes |
| Distinct voices | Configured (G8); audible only on a live call |
| SCORM export, as listed under Innovation | No: Deferred (EXT). Do not claim it |
| Scorecard within minutes of the call | Yes, in the dashboard; SMS or email No |

## 8. Submission checklist

| Item | Status |
|---|---|
| Working voice agent with Conversation Relay and an LLM backend | **Blocked**: P3.9 and a live call |
| Text description | Drafted (`docs/submission/devpost.md`) |
| Public repo with visible license | Done (MIT detected by GitHub) |
| Demo video under 3 minutes with an early live call | Blocked (P9.4) |
| Phone number for judges; scenario selection by IVR or webhook | Blocked (P9.5). Four scenarios and a key-press menu exist (G6, G7); the judge number waits on Twilio credit |
| Architecture write-up | Done (`docs/architecture.md`) |
| English | Done |

## Gap backlog summary

| ID | Gap | Size | Needs from the owner |
|---|---|---|---|
| G1 | Frequently missed rubric items in the cohort report | Small | DONE 2026-12-30 |
| G2 | Timestamps on feedback moments | Small | DONE 2026-12-30 |
| G3 | Latency percentiles per character | Small | DONE 2026-12-30 |
| G4 | Per-tenant dashboard API rate limit | Small | DONE 2026-12-30 (default 600 per minute) |
| G5 | Alert signal for dropped calls and scoring failures | Small to medium | DONE 2026-12-30 (log-based; no outbound webhook) |
| G6 | Scenario assignment to cohorts with deadlines, completion tracking, DTMF scenario menu | Large | DONE 2026-12-30 (decision 0010) |
| G7 | Three more fictional scenarios with personas (hostile customer, supplier crisis, incident command) and a legal character | Large (content) | DONE 2026-12-30 (decision 0009, Q14) |
| G8 | Distinct voice per character | Medium | DONE 2026-12-30 (scenario 1.1.0, decision 0009) |
| G9 | Encryption of transcripts at rest | Medium | DONE 2026-12-30 (env key, decision 0009) |
| G10 | Per-tenant settings: retention, scenarios, phone number to tenant mapping | Large | DONE 2026-12-30 (decision 0011) |
| G11 | Scenario authoring UI | Large | DONE 2026-12-30 (decision 0012) |
| G12 | PostgreSQL store | Large | DONE 2026-12-30 (decision 0013); `npm run test:pg` 112/112 on postgres:19-alpine |
| G13 | Trainee PIN phone access | Medium | DONE 2026-12-30 (decision 0010) |

Deferred (EXT) by decision and not started: SSO, SCORM/xAPI, SMS or email scorecards, audio recording.
