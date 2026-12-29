# Repository Audit (Phase 0)

Date: 2026-12-29
Scope: read-only inspection. No application code, dependencies, or cloud resources were created.

## 1. What the repository is

A Kiro governance scaffold, not an application. `README.md` and `docs/implementation-status.md` both say so.

| Item | Finding |
|---|---|
| Application source | None |
| Dependency manifests / lockfiles | None (`package.json`, `pyproject.toml`, etc. absent) |
| Tests | None |
| CI workflows | None |
| `.env.example` | None (`.gitignore` already excludes `.env`, `.env.*`, keys, `secrets/`) |
| Junie/AGENTS instructions | None found. Kiro steering exists in `.kiro/steering/` (5 files) |
| Git history | Folder is not a git repository (`git log` returns "not a git repository") |
| Backend / frontend / database / AI provider / voice integration | None chosen or built |
| Spec | `requirements.md` (source brief, authoritative). `design.md` and `tasks.md` are stubs marked NOT APPROVED |
| License | `LICENSE` present (type not yet reviewed against hackathon requirement) |

Consequence: "preserve the existing stack" has nothing to preserve. The stack is a new decision (see ARCHITECTURE_DECISIONS.md, AD-01).

## 2. Baseline test results

No tests exist, so there is no baseline to run.

| Check | Result |
|---|---|
| Unit / integration tests | N/A, none exist |
| Lint / static analysis | N/A, no config |
| Dependency / security scan | N/A, no manifests |

Environment found: Node `v26.15.1`, Python `3.12.7`. `npm` fails in PowerShell because script execution is disabled (`npm.ps1 cannot be loaded`). Use `npm.cmd`, or ask the owner to change the execution policy. I changed nothing.

## 3. Feature inventory

| Feature | Status |
|---|---|
| Twilio webhook / Conversation Relay WebSocket | Not implemented |
| Scenario engine, personas, handoffs, memory, scoring | Not implemented |
| Trainer dashboard | Not implemented |
| Safety notice / stop conditions | Not implemented |
| Governance, steering, requirements | Present |

## 4. Conflicts between the two instruction sources

The Junie master prompt and `requirements.md` disagree in places. Each needs a decision from you (tracked in `docs/open-questions.md`).

| # | Topic | Junie prompt | requirements.md | Proposed handling |
|---|---|---|---|---|
| C1 | Product framing | Difficult-conversation training; fictional; trainer dashboard | Enterprise corporate crisis-negotiation (ransomware, hostile customer, etc.) | Use the Junie framing for CORE. Use a fictional ransomware-negotiation scenario as the demo scenario, since the brief names it. |
| C2 | Multi-tenancy, SSO/SAML/OIDC, SCORM/xAPI | Not in CORE | "Day 1" enterprise requirements | Carry `tenant_id` in the data model and enforce it server-side from Phase 2 onward. Defer SSO and SCORM/xAPI to EXT. Needs approval. |
| C3 | Recording and consent | Simulation notice only | Mandatory recording disclosure, consent capture, PII redaction | Keep disclosure and consent in Phase 1 (cheap, and the steering files require it). Decide whether we record audio at all (Q5). |
| C4 | Handoff mechanism | Controlled handoff, orchestrator-owned | End the Relay session and open a new one via `<Connect action>` | Consistent. See AD-05. |
| C5 | Storage | "Preserve existing" | Redis + PostgreSQL + S3 append-only | Start with one embedded store behind an interface. See AD-03. |
| C6 | Scenario domain | Generic NPC crisis scenarios | Personas include cybercriminal, supplier, incident command | Ship one deep scenario first. |
| C7 | Governance wording | "Do not advance until approved" | Steering: present a plan and wait for approval before broad or security-sensitive changes | Compatible. Both mean stop after each phase. |

## 5. Twilio integration verification

Verified from official docs on 2026-12-29. Details are in `docs/integration-evidence.md`.

| Claim | Status |
|---|---|
| `<Connect><ConversationRelay url=... />` TwiML noun with `action` callback | VERIFIED |
| Setup, prompt, interrupt, dtmf, info, error inbound message types | VERIFIED |
| Outbound `text`, `play`, `sendDigits`, `language`, `config`, `hints`, `end` messages | VERIFIED |
| `X-Twilio-Signature` sent on WebSocket handshake; validate with auth token and URL | VERIFIED |
| `applicationReconnect`, `interruptSensitivity`, `turnMinSilence`, `ignoreBackchannel`, `speechTimeout` attributes exist | VERIFIED (names only; value ranges and defaults not recorded) |
| `end` message with `handoffData` returns to the `<Connect action>` URL | VERIFIED |
| TTS providers Google, Amazon, ElevenLabs | VERIFIED. The exact voice list is UNVERIFIED |
| Account must accept the AI/ML addendum in Console before use | VERIFIED |
| Can the TTS voice be switched mid-session without ending it | UNVERIFIED (see Q4) |
| Starter repos: OpenAI starter reachable and describes ngrok plus `/twiml` flow | PARTIAL (README only; code not read) |
| Anthropic, Gemini, TAC SDK starters, multilingual sample, hackathon resources page | NOT REVIEWED |
| Hackathon dates (Dec 1, 2026 to Jan 25, 2027) quoted in requirements.md | UNVERIFIED |

Date risk: if the Jan 25, 2027 deadline is right, about 27 days remain. Ten phases with a stop after each is tight. See the roadmap.

## 6. Incomplete or unsafe items found

1. `design.md` and `tasks.md` are unapproved stubs.
2. `integration-evidence.md` was empty before this audit. It is now filled in.
3. No safety text (simulation disclaimer, real-emergency fallback) exists anywhere.
4. The spec says "audit append-only / immutable". Do not claim immutability unless the store enforces it (steering rule).
5. The brief proposes SMS/email scorecards. That sends trainee data to a third party and needs a privacy review.
6. The brief's PII scrubbing of transcripts is regex-based and will miss things. Do not describe it as compliance.

## 7. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Schedule (about 27 days to a deadline that is itself unverified) | High | Confirm dates. Cut EXT. Demo-first ordering (roadmap section 3). |
| Live Twilio needs credentials, a number, and a public `wss://` URL | High | Mock Twilio in CI. Live tests only after you provide credentials. |
| LLM latency makes calls feel slow | High | Stream tokens to Twilio. Keep replies short. Measure and report real numbers only. |
| LLM leaks hidden facts | High | Engine-owned disclosure. Validate output before speaking. |
| Handoff mechanism uncertainty | Medium | Spike in Phase 4 before building around it. |
| PowerShell execution policy blocks `npm` | Low | Use `npm.cmd`. |

## 8. Recommendation

Proceed to Phase 1 only after you answer the blocking questions in `docs/open-questions.md` (Q1 stack, Q2 LLM provider, Q3 tenancy scope, Q6 deadline).
