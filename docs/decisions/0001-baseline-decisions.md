# 0001 Baseline decisions

Date: 2026-12-29
Approver: project owner (user)

| ID | Decision | Alternatives considered | Consequences |
|---|---|---|---|
| Q1 | Backend is TypeScript on Node (Fastify, `ws`, zod, vitest). Use `npm.cmd` in PowerShell. | Python/FastAPI | See AD-01 in `docs/implementation/ARCHITECTURE_DECISIONS.md` |
| Q3 | `tenant_id` is in every table and repository call in CORE. SSO, SCORM/xAPI and tenant admin UI are EXT. | Full enterprise scope on Day 1 | Assumption A2 in requirements.md is confirmed |
| Q5 | No raw audio stored. Transcripts persist only after consent acknowledgment. SMS and email scorecards are EXT. | Store audio, send scorecards | Assumption A3 is confirmed |
| Q6 | Deadline is Jan 25, 2027. | none | Roadmap schedule risk stands. See promo-code note below |
| Q9 | `git init` in this folder. A remote repository will be provided by the owner when ready. | none | No push without the owner's remote and approval |
| Q8 | Use `npm.cmd`. Execution policy unchanged. | Change policy | none |
| Q10 | License is MIT (see review below). | none | Copyright holder name needed |

## License review (Q10)

Source: https://twilio.devpost.com/rules, accessed 2026-12-29. The rules require a public repository that contains an open source license file, detectable and visible in the repository's About section.

- Existing `LICENSE` is the MIT License, 15 lines. MIT is an OSI-approved open source license, so it meets the requirement.
- The copyright line reads "Copyright (c) 2026" with no holder. A holder name is needed. Not invented here. Owner to supply.
- GitHub detects a license from standard text, so do not edit the body. Confirm "About" shows MIT after the first push (task P9.7).
- The rules also say the project must be newly created or significantly modified after the submission period start, and entrants should explain this. Add this explanation to the Devpost text (P9.6).

## Schedule note from the rules (relevant to Q6)

- Conversation Relay is not available on Twilio trial accounts. A live call needs an upgraded account.
- A $25 promo code can be requested by Jan 22, 2027, 12:00 pm Pacific. Processing takes three business days. No fulfillment from Dec 23 to Jan 4. Codes expire Jan 25, 2027, 5 pm Pacific.
- Consequence: the owner should upgrade the account and request the code now. Live tests (P1.13, P4.5, P8.6) depend on it.
