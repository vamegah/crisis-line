# Phase 9 report: submission packaging

Date: 2026-12-29
Branch: `feat/phase-9-submission`
Status: OFFLINE ITEMS DONE. The final review (P9.G) stays open. The submission still needs the OpenAI adapter (P3.9), the live tests (P1.13, P4.5, P8.6), the demo video (P9.4), a judge phone number (P9.5) and the live results in the Devpost text (P9.6). All of these need the owner's Twilio credit and an OpenAI key (decision 0002). Hackathon deadline: January 25, 2027.

## Gate results (run p9a)

No application code changed in this phase. The only new script is `.kiro/hooks/scan-history.ps1`.

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` | exit 0 |
| Lint | `npm.cmd run lint` | exit 0, 0 problems |
| Tests | `npm.cmd run test` | exit 0. 30 files, 412 tests, 412 passed. 41.8 s |
| Build | `npm.cmd run build` | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan (working tree) | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |
| Secret scan (git history) | `.kiro/hooks/scan-history.ps1` | exit 0: 17 commits, 16,356 added lines, 157 files ever committed, no findings |

## What was done

| Task | Result | Files |
|---|---|---|
| P9.1 README, setup, env, license | README rewritten with an honest status table. Setup guide corrected (Node 26, content lock check, what the offline model does). LICENSE: the warranty paragraph was cut short, so GitHub showed "Other"; restored the full standard MIT text | `README.md`, `docs/operations/local-setup.md`, `LICENSE` |
| P9.2 Architecture | Components, session state machine, turn pipeline, handoff sequence, scoring pipeline, security controls; Mermaid diagrams | `docs/architecture.md` |
| P9.3 Scenario and persona docs | Removed outdated limits; documented where signals come from, the voice limit and the adapter status. Q7 marked answered, Q4 status updated | `docs/scenarios/harbor-freight-ransomware.md`, `docs/characters/README.md`, `docs/open-questions.md` |
| P9.4 Demo script | Timed script, 2:45. Needs a live call and the real model to record | `docs/submission/demo-script.md` |
| P9.5 Judge access | BLOCKED. Inbound-number plan, cost controls, dashboard access question | `docs/submission/judge-access.md` |
| P9.6 Devpost and safety | Safety and limitations statement done. Devpost text drafted with `[UPDATE AFTER LIVE TEST]` markers | `docs/safety-and-limitations.md`, `docs/submission/devpost.md` |
| P9.7 Public-repo checklist | Done; history scanner added | `docs/submission/public-repo-checklist.md`, `.kiro/hooks/scan-history.ps1` |

## Findings while writing

- **The safety-statement draft overstated the output filter.** The code check blocks links, phone-number-like digits, "not a simulation" claims, undisclosed facts and repeats. It does not block threats or hacking instructions; those are prompt instructions only. The statement now says so, and it lists this as a limitation.
- **The demo needs a decision.** The opening (notice plus consent question) takes about 30 seconds, while the video needs a live call within 15 seconds. The script proposes a captioned cut and advises against making the notice skippable.

## Acceptance criteria (R12)

| AC | Status |
|---|---|
| AC12.1 Public repo with visible license, README, setup guide | Met after merge (license badge to re-check on GitHub) |
| AC12.2 Architecture write-up with diagram, handoff and scoring pipeline | Met |
| AC12.3 Demo video under 3 minutes with a live call early | NOT MET: needs live call and model |
| AC12.4 Judge phone number or outbound trigger | NOT MET: blocked on the account |
| AC12.5 Safety and limitations statement | Met |
| AC12.6 English-language materials | Met |

## Remaining to submit

1. OpenAI key: build and verify the adapter (P3.9) against current OpenAI docs, and record the evidence.
2. Twilio credit: upgrade the account, deploy, and run live tests P1.13, P4.5 (handoff callback and voice switch) and P8.6 (full call).
3. Record the video (P9.4); fill in the Devpost placeholders (P9.6); publish the judge number (P9.5).
