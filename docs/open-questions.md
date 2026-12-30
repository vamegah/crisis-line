# Open Questions

| ID | Question / ambiguity | Why it matters | Evidence/options | Decision owner | Status |
|---|---|---|---|---|---|
| Q1 | Backend stack: TypeScript/Node (proposed) or Python/FastAPI? | Every later phase depends on it | AD-01 | You | ANSWERED 2026-12-29, see docs/decisions/0001-baseline-decisions.md |
| Q2 | Which LLM provider (OpenAI, Anthropic, Gemini)? Do you have a key and budget? | Adapter, structured output method, latency | AD-06 | You | ANSWERED 2026-12-29: OpenAI, see docs/decisions/0003-model-provider-openai.md |
| Q3 | Is multi-tenancy in CORE (`tenant_id` everywhere) with SSO and SCORM deferred to EXT? | Brief says "Day 1"; your prompt omits it | AD-07 | You | ANSWERED 2026-12-29, see docs/decisions/0001-baseline-decisions.md |
| Q4 | Can `config` switch the TTS voice inside one Relay session, or must handoff use `end` plus a new `<Connect>`? | Handoff design and audio gap | AD-05; needs a live spike | Engineering, with live credentials | OPEN. Handoff uses `end` plus `<Connect action>` (documented path); the live spike P4.5 is deferred (decision 0002) |
| Q5 | Do we store raw audio? Capture recording consent? Send SMS or email scorecards? | Privacy, retention, third-party data flow | AD-10 | You | ANSWERED 2026-12-29, see docs/decisions/0001-baseline-decisions.md |
| Q6 | Confirm hackathon deadline (brief says Jan 25, 2027) and the count of days available | Scope and phase ordering | Roadmap section 3 | You | ANSWERED 2026-12-29, see docs/decisions/0001-baseline-decisions.md |
| Q7 | Fictional demo scenario and names acceptable (Harbor Freight Logistics, Mara Voss, Dale Pruitt)? | Scenario content, Phase 2 | Roadmap section 4 | You | ANSWERED 2026-12-29: approved by the owner before Phase 2 |
| Q8 | Fix PowerShell execution policy, or accept `npm.cmd`? | Developer ergonomics | Audit section 2 | You | ANSWERED 2026-12-29, see docs/decisions/0001-baseline-decisions.md |
| Q9 | Initialize git in this folder? Folder name says "Kiro-Setup" and it is not a repo | Needed for diffs and a public repo | n/a | You | ANSWERED 2026-12-29, see docs/decisions/0001-baseline-decisions.md |
| Q11 | Which brief gaps (G1 to G13 in `docs/brief-traceability.md`) should be built before submission? | Several brief features are partial or missing; time to the deadline is limited and credentials are still pending | Recommended now: G1 to G5 and G9 (offline-testable). G7 and G8 need content and voice choices. G6, G10 and G11 are large | You | OPEN |
| Q10 | Which license for the public repo? Existing `LICENSE` type not reviewed | Hackathon requires open source | n/a | You | ANSWERED 2026-12-29, see docs/decisions/0001-baseline-decisions.md |