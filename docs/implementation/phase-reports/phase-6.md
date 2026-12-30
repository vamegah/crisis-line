# Phase 6 report: deterministic scoring and feedback

Date: 2026-12-29
Branch: `feat/phase-6-scoring`
Status: GATE PASSED on offline evidence (fixture sessions, fake model, in-memory and SQLite stores). No live calls (decision 0002). Choices approved in decision 0005.

## Gate results (final run p6b)

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` | exit 0 |
| Lint | `npm.cmd run lint` | exit 0, 0 problems |
| Tests | `npm.cmd run test` | exit 0. 25 files, 355 tests, 355 passed. 15.8 s |
| Build | `npm.cmd run build` | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |

No new dependencies. Earlier run p6a (typecheck, lint, test) also passed: 355 of 355.

## What was built

| Task | Files |
|---|---|
| P6.1 Rubric schema with semantic checks against scenarios, loader, v1 rubric, docs | `src/scoring/rubric.ts`, `rubrics/negotiation-core/1.0.0.json`, `docs/scoring/README.md` |
| P6.2 Rule predicates | `src/scoring/predicates.ts` |
| P6.3 Evidence from the consented transcript and stored scenario events; model suggestions confirmed by predicates | `src/scoring/evidence.ts`, `src/scoring/scorer.ts` |
| P6.4 Pure scorer with outcome evaluation, canonical JSON and hash; automatic scoring at session end | `src/scoring/scorer.ts`, `src/scoring/service.ts`, `src/simulation/session-service.ts` (`onSessionEnded`), `src/app.ts`, `src/server.ts` |
| P6.5 Feedback builder with transcript moments read at view time | `src/scoring/feedback.ts` |
| P6.6 Append-only score records, re-score with `supersedes` and audit entry, per-trainee history, score retention and deletion | `src/store/{types,memory,sqlite}.ts` (migration v3), `src/privacy/retention.ts`, `src/config/env.ts`, `.env.example` |
| P6.7 Determinism (repeated, reordered, separate process) and bypass tests | `tests/unit/scoring.test.ts`, `tests/fixtures/{scoring-fixture,score-cli}.ts` |
| Tests | new `tests/unit/scoring.test.ts`, `tests/unit/scoring-service.test.ts`; updated `privacy`, `privacy-store`, `config`, `store-contract`, `voice-flow` tests, `tests/helpers.ts` |

Existing tests changed because contracts changed: purge cutoffs and counts gained a `scores` field, deletion counts gained `scores`, retention config gained `scoreDays`, schema versions are now `[1, 2, 3]`, and the app takes a rubric registry.

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| AC8.1 Versioned rubric; dimensions define behavior, evidence, scale, weight, missing-evidence rule, examples | Met | rubric tests; examples checked against their predicates |
| AC8.2 Same evidence and rubric version give the same score, repeated and across processes | Met | repeated and reordered runs; separate Node process (`tsx`) gives the same canonical JSON and hash |
| AC8.3 Every score item references existing transcript turn ids | Met | fixture and service tests |
| AC8.4 Model suggestions accepted only with an existing turn and a satisfied predicate; failures recorded | Met | `predicate_failed` and `turn_not_found` decisions stored; a suggestion without supporting words adds nothing |
| AC8.5 Missing evidence gives `not_demonstrated` with explanation, no invented score | Met | `zero` and `exclude` cases; `score: null` when excluded |
| AC8.6 Result includes rubric version, score, evidence refs, explanation, outcome, timestamp | Met | service test |
| AC8.7 Feedback lists strengths, improvements, moments, achieved objectives | Met | feedback tests |
| AC8.8 No claims about mental state or personality | Met | pattern test over rubric text and generated feedback |
| AC8.9 Score history per trainee and session; re-score never overwrites | Met | re-score test; `listScoresByTrainee` |

## Security and privacy findings

- Scores come only from code predicates over stored, redacted transcript text. The dialogue model cannot set a score; its observations are suggestions that a predicate must confirm on the same turn.
- Sessions without consent are never scored from speech; they get a `not_scorable` record.
- Score records hold turn ids, not transcript text, so a score kept for 365 days holds no speech after the 30-day transcript purge. Feedback moments then show as unavailable (test).
- Re-scores are audited with actor and ids only. Scores are deleted with the trainee and are isolated per tenant (tests on both stores).
- Scoring runs after the call ends, outside the call path; a failure is logged and does not affect the caller.

## Not done, unverified, or known limits

- Predicates are keyword rules; they miss paraphrases and see only redacted text. Accuracy against real calls is unmeasured until live calls (decision 0002) and a real model.
- The rubric judges words only, not tone or timing.
- Re-score and feedback have no HTTP routes or authorization yet (Phase 7 RBAC).
- A turn still in flight when the socket closes can be missing from the automatic score; a re-score includes it.
- Only one rubric exists, tied to the one demo scenario.
