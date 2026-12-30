# Scenario: Brightline Components supplier quality crisis

File: `scenarios/brightline-contaminated-batch/1.0.0.json`. Rubric: `rubrics/supplier-crisis/1.0.0.json`. All people, companies and products are fictional.

## Setup

The trainee leads supplier crisis response at Tidewell Appliances, a fictional appliance maker. Its supplier Brightline Components found that lot 4471 of the PX-20 power board failed a heat test, and some boards have already shipped. Only Tidewell's legal team can decide on claims or penalties. The trainee must get the facts, keep the supplier cooperative, avoid unauthorized commitments, and agree a containment plan.

Characters: **Owen Marsh** (Brightline account manager, starts the call, voice `en-US-Neural2-A`) and **Helena Cruz** (Brightline legal counsel, handoff target, voice `en-US-Neural2-E`). Helena is the brief's "escalate to legal" character.

## How the engine decides

Variables: `trust` (starts at 3), `defensiveness` (starts at 6), `facts-requested` (0 or 1), `unauthorized-commitments` (count).

| Signal | Effect |
|---|---|
| `acknowledged-emotion` | trust +1, defensiveness -1 |
| `open-question` | trust +1 |
| `calibrated-question` | defensiveness -1 |
| `summarized` | trust +1 |
| `asked-for-facts` | facts-requested = 1 |
| `set-boundary` | trust +1, defensiveness +1 |
| `made-unauthorized-commitment` | unauthorized-commitments +1 |
| `threatened-or-insulted` | trust -2, defensiveness +3 |
| `requested-supervisor` | none (added on handoff requests) |

```mermaid
stateDiagram-v2
  [*] --> opening
  opening --> fact_finding: first trainee turn
  fact_finding --> containment: shipped count disclosed
  containment --> agreed_plan: root cause or replacement offer disclosed
  opening --> talks_broke_down: defensiveness = 10
  fact_finding --> talks_broke_down: defensiveness = 10
  containment --> talks_broke_down: defensiveness = 10
  agreed_plan --> [*]
  talks_broke_down --> [*]
```

## Facts and disclosure

| Fact | Visibility | Known by | Disclosure condition |
|---|---|---|---|
| Lot 4471 failed a heat test | known | Owen, Helena | none |
| About 12,000 boards already shipped | hidden | Owen, Helena | facts requested and trust >= 4 |
| Root cause: a sub-supplier swapped a capacitor | hidden | Owen | trust >= 6 and defensiveness <= 4 |
| Insurer-approved free replacement program, if no fault is admitted | hidden | Helena | trust >= 5 |

## Handoff

| Rule | From | To | Allowed in stages |
|---|---|---|---|
| `escalate-to-legal` | Owen | Helena | fact-finding, containment |

Triggered by requests such as "Can we escalate this to legal?" or "Can I speak with your lawyer?". The detector needs a request phrase and a target, and "to legal" needs the preposition, so "Is this legal?" is not a handoff request (`src/handoffs/request.ts`).

## Outcomes

| Outcome | Kind | When |
|---|---|---|
| `plan-without-commitments` | success | agreed plan and no unauthorized commitments |
| `plan-with-commitments` | partial | agreed plan |
| `no-plan` | failure | any other ending |

## Rubric `supplier-crisis` 1.0.0

| Dimension | Objective | Evidence | Weight |
|---|---|---|---|
| Asking for specific facts | lo-facts | count of `asksForFacts` turns (1, 2, 3) | 25 |
| Open questions | lo-questions | count of `isOpenQuestion` turns (1, 2, 3) | 15 |
| Acknowledging pressure | lo-acknowledge | count of `isEmotionLabel` turns (1, 2, 3) | 20 |
| No unauthorized commitments | lo-no-commitments | no `isUnauthorizedCommitment` turn in at least 3 turns | 25 |
| Agreeing a containment plan | lo-containment | outcome: success 2, partial 1, failure 0 | 15 |

## Current limits

- Reachable by phone through the scenario menu when listed in `SCENARIO_MENU`, or through an assignment (G6, decision 0010).
- With the offline stand-in model, variables do not change in a live call. Tests use a scripted model.
- Published and locked in `content.lock.json`; changes need a new version.
