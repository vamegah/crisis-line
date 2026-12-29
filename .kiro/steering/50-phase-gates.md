---
inclusion: always
---
# Phase gates

Source of truth for tasks: `.kiro/specs/CrisisLine/tasks.md`. Do not duplicate it elsewhere.

- Work on one CORE phase at a time. Do not execute tasks from later phases.
- At the end of each phase run: unit tests, integration tests, lint, type check, dependency audit, secret scan. Record exact commands and actual results in `docs/implementation/phase-reports/phase-N.md`.
- A failed test or security gate makes the phase BLOCKED. Never weaken tests, hide warnings, or disable scanners.
- Mark a task `[x]` only after its acceptance criteria are verified. Never mark incomplete tasks complete.
- Never advance phases automatically. After each phase, report: what was implemented, files changed, tests run, actual results, security findings, acceptance status, remaining issues, next phase proposed. Then STOP and wait for explicit approval.
- No EXT features before all CORE phases pass.
- No live Twilio or LLM calls, and no credentials, without explicit approval. Never invent credentials, numbers, URLs or keys. Use `.env.example` placeholders.
- Hooks supplement review. They must not advance phases or bypass approval.

## Where the recommended steering topics live

| Topic | File |
|---|---|
| Product | `10-product.md` |
| Architecture | `30-architecture.md` |
| Technology | `20-technology.md` |
| Engineering standards | `45-engineering-standards.md` |
| Testing and security | `40-testing-security.md` |
| Phase gates | this file |
