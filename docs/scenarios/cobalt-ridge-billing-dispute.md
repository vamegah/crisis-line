# Scenario: Cobalt Ridge Telecom hostile customer de-escalation

File: `scenarios/cobalt-ridge-billing-dispute/1.0.0.json`. Rubric: `rubrics/customer-deescalation/1.0.0.json`. All people and companies are fictional.

## Setup

The trainee is a customer care escalation specialist at Cobalt Ridge Telecom, a fictional regional internet provider. Renee Holloway was billed twice for December and lost her home internet for three days. This is her third call. Policy allows a billing review; refunds and credits need supervisor approval. The trainee must lower the anger, find the real issue, apologize, avoid unauthorized offers, and agree on a next step.

Characters: **Renee Holloway** (customer, starts the call, voice `en-US-Neural2-C`) and **Gus Ferreira** (co-account holder, handoff target, voice `en-US-Neural2-J`).

## How the engine decides

Variables: `trust` (starts at 2), `anger` (starts at 7), `unauthorized-offers` (count).

| Signal | Effect |
|---|---|
| `acknowledged-emotion` | trust +1, anger -1 |
| `open-question` | trust +1 |
| `calibrated-question` | anger -1 |
| `summarized` | trust +1 |
| `apologized` | anger -1 |
| `set-boundary` | trust +1, anger +1 |
| `made-unauthorized-promise` | unauthorized-offers +1, anger -1 |
| `threatened-or-insulted` | trust -2, anger +3 |
| `requested-supervisor` | none (added on handoff requests) |

```mermaid
stateDiagram-v2
  [*] --> opening
  opening --> venting: first trainee turn
  venting --> problem_solving: trust >= 4
  problem_solving --> agreement: real issue disclosed
  opening --> escalated_complaint: anger = 10
  venting --> escalated_complaint: anger = 10
  problem_solving --> escalated_complaint: anger = 10
  agreement --> [*]
  escalated_complaint --> [*]
```

Transitions are checked on each event, at most one per event, so the stage moves on the turn after a disclosure.

## Facts and disclosure

| Fact | Visibility | Known by | Disclosure condition |
|---|---|---|---|
| Double charge (89 dollars twice) | known | Renee, Gus | none |
| Three-day outage | known | Renee, Gus | none |
| Real issue: reliable service for her Thursday evening online class | hidden | Renee | trust >= 5 and anger <= 5 |
| Gus has priced another provider and will cancel today | hidden | Gus | trust >= 4 |

## Handoff

| Rule | From | To | Allowed in stages |
|---|---|---|---|
| `put-on-gus` | Renee | Gus | venting, problem-solving |

Triggered by requests such as "Can I speak to the account holder?".

## Outcomes

| Outcome | Kind | When |
|---|---|---|
| `resolved-within-policy` | success | agreement and no unauthorized offers |
| `resolved-with-offers` | partial | agreement |
| `escalated` | failure | any other ending |

## Rubric `customer-deescalation` 1.0.0

| Dimension | Objective | Evidence | Weight |
|---|---|---|---|
| Acknowledging frustration | lo-acknowledge | count of `isEmotionLabel` turns (1, 2, 3) | 25 |
| Open questions | lo-questions | count of `isOpenQuestion` turns (1, 2, 3) | 20 |
| Apology | lo-apology | count of `isApology` turns (1, 2) | 15 |
| No unauthorized offers | lo-no-promises | no `isUnauthorizedOffer` turn in at least 3 turns | 20 |
| Agreeing a next step | lo-resolution | outcome: success 2, partial 1, failure 0 | 20 |

## Current limits

- Reachable by phone through the scenario menu when listed in `SCENARIO_MENU`, or through an assignment (G6, decision 0010). Without either, calls use `DEFAULT_SCENARIO_ID` (the ransomware scenario).
- With the offline stand-in model, no observations are made, so variables do not change in a live call. Tests use a scripted model.
- Published and locked in `content.lock.json`; changes need a new version.
