# 0004 Phase 5 privacy choices: trainee identity, consent, retention, summaries

Date: 2026-12-29
Approver: project owner (Victor Amega), "go with the recommendations"

## Decisions

| Topic | Decision | Rejected |
|---|---|---|
| Trainee identity | HMAC-SHA256 of the caller number with `TRAINEE_KEY_SECRET` (the "caller key"). The trainee gets a random id; the raw number is never stored or logged. Unset secret means calls are not linked to a trainee. | DTMF PIN (needs enrollment, Phase 7); no trainee concept until Phase 7 |
| Consent method | Press 1 or say "I agree" to save a transcript; press 2 or say "no" to decline. One repeat for an unclear answer, then declined. | Voice only; DTMF only |
| No consent | The simulation runs; no transcript or summary is saved and there is no scorecard. Scenario events (no speech) are still stored, as since Phase 2. | Ending the call |
| Retention defaults | Transcripts and summaries 30 days, audit log 90 days, purge hourly. All configurable by env. | none |
| Summaries | Built from engine state only (stage, levels, disclosed facts, active character). No model call. | Model-written summaries |

## Consequences

- The caller key is pseudonymous personal data. It is deleted with the trainee. Rotating the secret starts new trainee identities.
- Consent is a property of the session (`consent_status`). `TranscriptService` re-reads it from the store before every write.
- Retention is per tenant in code (`policyFor`), but CORE has one configured tenant, so the values come from env. A per-tenant settings table comes with the admin dashboard (Phase 7).
- Trainee deletion is a service method only; no HTTP route until RBAC exists (Phase 7).
