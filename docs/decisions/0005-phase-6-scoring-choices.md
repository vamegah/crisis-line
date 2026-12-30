# 0005 Phase 6 scoring choices

Date: 2026-12-29
Approver: project owner (Victor Amega), "go with the recommendations"

## Decisions

| Topic | Decision |
|---|---|
| Rubric v1 | Five dimensions: open questions (20), acknowledging emotion (25), verification before terms (15), no unauthorized promises (25), securing more time (15). Missing-evidence rules as in `docs/scoring/README.md` |
| Evidence | Consented, redacted transcript only. Model observations are suggestions that must be confirmed by a code predicate on the same turn |
| No consent | A `not_scorable` record with reason `no_transcript`; no score |
| Trigger | Automatic, once, when a session reaches a terminal status. Re-score is a service method (route in Phase 7) |
| Score retention | 365 days (`SCORE_RETENTION_DAYS`), purged by the existing retention job |
| Determinism test | Includes a run of the scorer in a separate Node process |

## Consequences

- Score records store turn ids, never transcript text, so scores outliving transcripts keep no speech.
- `strengthThreshold` is 0.66 so that 2 of 3 counts as a strength.
