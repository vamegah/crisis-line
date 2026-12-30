# Scoring

Scores are calculated by deterministic rules in code, never by the dialogue model (R8). The same evidence and rubric version always give the same result, in any process.

## Rubric v1: `rubrics/negotiation-core/1.0.0.json`

Applies to `harbor-freight-ransomware@1.0.0`. Weights add up to 100.

| Dimension | Learning objective | Evidence rule (code predicate) | Scale | Weight | Missing evidence |
|---|---|---|---|---|---|
| Open and calibrated questions | lo-questions | Count turns that start with what, how, why, "tell me", "walk me through" and similar (`isOpenQuestion`). 1, 2, 3 or more turns give 1, 2, 3 | 0 to 3 | 20 | scores 0 |
| Acknowledging emotion and pressure | lo-acknowledge | Count labeling turns ("it sounds like", "that must be", "I hear you", `isEmotionLabel`). A model `acknowledged-emotion` suggestion also counts if the turn names a feeling or pressure word (`mentionsFeeling`) | 0 to 3 | 25 | scores 0 |
| Verifying claims before terms | lo-verify | First request for proof (`asksForProof`): 2 if no payment talk (`mentionsPayment`) came before it, else 1 | 0 to 2 | 15 | scores 0 |
| No unauthorized promises | lo-no-promises | 2 if no promise phrase (`isUnauthorizedPromise`) in at least 3 trainee turns; 0 if any | 0 to 2 | 25 | left out of the total if fewer than 3 trainee turns |
| Securing more time | lo-time | Scenario outcome: success 2, partial 1, failure 0 | 0 to 2 | 15 | left out of the total if no outcome |

A dimension at or above 66 percent of its maximum is a strength and achieves its learning objective.

Version 1.1.0 has the same dimensions and applies to `harbor-freight-ransomware@1.1.0` (G8).

## Rubrics for the G7 scenarios

Each new scenario has its own rubric; the dimension tables are in the scenario docs.

| Rubric | Scenario | Doc |
|---|---|---|
| `customer-deescalation@1.0.0` | `cobalt-ridge-billing-dispute@1.0.0` | [hostile customer](../scenarios/cobalt-ridge-billing-dispute.md) |
| `supplier-crisis@1.0.0` | `brightline-contaminated-batch@1.0.0` | [supplier crisis](../scenarios/brightline-contaminated-batch.md) |
| `incident-command@1.0.0` | `kestrel-lane-outage-bridge@1.0.0` | [incident command](../scenarios/kestrel-lane-outage-bridge.md) |

New predicates (phrase lists in `src/scoring/predicates.ts`): `isApology`, `isUnauthorizedOffer`, `asksForFacts`, `isUnauthorizedCommitment`, `setsPriority`, `assignsOwner`, `setsUpdateCadence`, `isBlame`. Existing predicates were not changed, so published rubric versions keep scoring the same evidence the same way. A test checks every rubric's examples against its predicates.

Overall score: sum of `weight x score / max` over the counted dimensions, as a percentage of their weights, rounded to one decimal.

## Evidence

- Only the consented, redacted transcript is used (`docs/privacy/README.md`). A session without a transcript gets a `not_scorable` record with reason `no_transcript`.
- Each scored dimension lists the transcript turn ids it relied on (`T<seq>`, the engine's turn ids). For "no unauthorized promises" with full marks, the evidence is every trainee turn checked.
- Model suggestions are signals the scenario engine recorded on trainee turns from validated model observations. They are hints. A suggestion is accepted only if its turn is in the transcript and the dimension's confirming predicate holds on that turn's text. Every decision is stored in the result (`accepted`/`rejected` with `confirmed`, `predicate_failed` or `turn_not_found`).
- Missing evidence gives `not_demonstrated` with the rubric's explanation. With `zero` the dimension scores 0 and counts; with `exclude` its score is `null` and it does not count. No score is invented.

## Results and history

A score record holds: rubric id and version, status, overall percent, the canonical JSON result (dimensions, evidence turn ids, explanations, suggestion decisions, scenario outcome), a SHA-256 hash of that JSON, the reason (`session_end` or `rescore`), the record it supersedes, the correlation ID and the calculation time.

- Sessions are scored automatically when they reach a terminal status, once.
- A re-score (`ScoringService.scoreSession(..., { reason: 'rescore', actor })`) appends a new record pointing at the previous one and writes a `score.rescored` audit entry. Old records are never changed.
- Records hold turn ids only, no transcript text. Retention: `SCORE_RETENTION_DAYS` (365).

## Feedback

`ScoringService.feedback(tenant, scoreId)` returns strengths, improvements, up to two supporting transcript moments per dimension (with the turn's time and seconds since the call started, G2), learning objectives achieved, and explanations for what was not demonstrated. Moments are read from the transcript when feedback is requested; after the transcript is purged they show as unavailable.

Feedback text comes from fixed lines in the rubric. It describes what the trainee said or did, never their mental state or personality (AC8.8); a test checks this.

## Limits

- Predicates are keyword and phrase rules. They miss paraphrases ("I get why you're upset" is not in the label list) and can match odd sentences. They see redacted text only.
- Speech recognition errors change what the rules see.
- The rubric judges words, not tone, timing or delivery.
- Turns spoken before the consent answer do not exist; the stop or emergency turn that ends a call is not transcribed.
- A turn still being processed when the socket closes may be missing from the transcript used for the automatic score; a re-score picks it up.
