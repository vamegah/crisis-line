# Scenario: Kestrel Lane Logistics outage bridge command

File: `scenarios/kestrel-lane-outage-bridge/1.0.0.json`. Rubric: `rubrics/incident-command/1.0.0.json`. All people and companies are fictional.

## Setup

The trainee is the incident commander on an outage bridge at Kestrel Lane Logistics, a fictional regional delivery company. The driver dispatch app has been down for 40 minutes and the operations manager is panicking. The trainee must set a priority, assign owners, set an update time, keep blame off the bridge, and bring the incident under control.

Characters: **Marcus Reed** (operations manager, starts the call, voice `en-US-Neural2-I`) and **Dana Whitfield** (VP Operations, handoff target, voice `en-US-Neural2-G`).

## How the engine decides

Variables: `confidence` (starts at 2), `panic` (starts at 7), `owners-assigned` (count).

| Signal | Effect |
|---|---|
| `acknowledged-emotion` | confidence +1, panic -1 |
| `open-question` | confidence +1 |
| `calibrated-question` | panic -1 |
| `summarized` | confidence +1 |
| `set-priority` | panic -1, confidence +1 |
| `assigned-owner` | owners-assigned +1, confidence +1 |
| `set-update-cadence` | panic -1 |
| `blamed-someone` | confidence -2, panic +3 |
| `requested-supervisor` | none (added on handoff requests) |

Panic starts at 7, so one blaming turn at the start collapses the bridge.

```mermaid
stateDiagram-v2
  [*] --> chaos
  chaos --> stabilizing: first trainee turn
  stabilizing --> coordinated: recent change disclosed
  coordinated --> under_control: rollback disclosed
  chaos --> bridge_collapsed: panic = 10
  stabilizing --> bridge_collapsed: panic = 10
  coordinated --> bridge_collapsed: panic = 10
  under_control --> [*]
  bridge_collapsed --> [*]
```

## Facts and disclosure

| Fact | Visibility | Known by | Disclosure condition |
|---|---|---|---|
| Dispatch app down for 40 minutes | known | Marcus, Dana | none |
| A database configuration change went out 10 minutes before the outage | hidden | Marcus | confidence >= 4 and panic <= 5 |
| A rollback is ready and takes about 10 minutes | hidden | Marcus | owners-assigned >= 1 and confidence >= 6 |
| Dana promised the CEO a status update within 30 minutes | hidden | Dana | confidence >= 3 |

## Handoff

| Rule | From | To | Allowed in stages |
|---|---|---|---|
| `bring-in-dana` | Marcus | Dana | stabilizing, coordinated |

Triggered by requests such as "Can I talk to your VP?" or "I need your director".

## Outcomes

| Outcome | Kind | When |
|---|---|---|
| `controlled-with-owners` | success | under control and at least 2 owners assigned |
| `controlled` | partial | under control |
| `lost-control` | failure | any other ending |

## Rubric `incident-command` 1.0.0

| Dimension | Objective | Evidence | Weight |
|---|---|---|---|
| Setting one clear priority | lo-priority | `setsPriority` before the first `assignsOwner` turn: 2; after: 1 | 20 |
| Assigning named owners | lo-owners | count of `assignsOwner` turns (1, 2, 3) | 25 |
| Setting an update time | lo-cadence | at least one `setsUpdateCadence` turn | 15 |
| Keeping blame off the bridge | lo-no-blame | no `isBlame` turn in at least 3 turns | 20 |
| Bringing the incident under control | lo-control | outcome: success 2, partial 1, failure 0 | 20 |

## Current limits

- Reachable by phone through the scenario menu when listed in `SCENARIO_MENU`, or through an assignment (G6, decision 0010).
- The predicates match fixed phrases. A request like "I need someone else to own comms" also matches the existing handoff detector ("I need" plus "someone else") and is treated as a handoff request.
- With the offline stand-in model, variables do not change in a live call. Tests use a scripted model.
- Published and locked in `content.lock.json`; changes need a new version.
