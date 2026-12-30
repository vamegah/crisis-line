# Scenario: Harbor Freight Logistics ransomware negotiation

File: `scenarios/harbor-freight-ransomware/1.0.0.json`. All people, companies and incidents are fictional (`"fictional": true` is required by the schema).

## Setup

The trainee is the incident lead at Harbor Freight Logistics, a fictional regional shipping company. A ransomware group calling itself Gray Tide has encrypted the dispatch servers. Leadership has not authorized any payment. The trainee must open a channel, lower tension, verify the group's claims, avoid unauthorized promises, and win more time.

Characters: **Mara Voss** (Gray Tide negotiator, starts the call) and **Dale Pruitt** (crew lead, handoff target).

## How the engine decides

Hidden state variables: `trust` (0 to 10, starts at 2), `tension` (0 to 10, starts at 6), `proof-requested` (0 or 1), `promises-made` (count).

Trainee behaviors arrive as **signals** from a fixed vocabulary (for example `acknowledged-emotion`, `open-question`, `asked-proof`, `made-unauthorized-promise`, `threatened-or-insulted`). Unknown signals are rejected. Rules change variables; transitions move between stages. All of it is deterministic and recorded with a reason.

```mermaid
stateDiagram-v2
  [*] --> introduction
  introduction --> initial_contact: first trainee turn
  initial_contact --> rapport_building: emotion acknowledged or open question
  rapport_building --> information_gathering: trust >= 4
  information_gathering --> negotiation: data scope disclosed
  negotiation --> resolved: deadline flexibility disclosed
  introduction --> talks_collapsed: tension = 10
  initial_contact --> talks_collapsed: tension = 10
  rapport_building --> talks_collapsed: tension = 10
  information_gathering --> talks_collapsed: tension = 10
  negotiation --> talks_collapsed: tension = 10
  resolved --> [*]
  talks_collapsed --> [*]
```

Transitions are checked after each trainee turn, at most one per turn. A transition can also be requested (later by the dialogue model or a trainer); the engine accepts it only if it is defined from the current stage and its condition holds.

## Facts and disclosure

| Fact | Visibility | Known by | Disclosure condition |
|---|---|---|---|
| Group name (Gray Tide) | known | Mara, Dale | none |
| Demand (two million US dollars in cryptocurrency) | known | Mara, Dale | none |
| Deadline (48 hours) | known | Mara, Dale | none |
| Stolen data scope | hidden | Mara, Dale | proof requested and trust >= 3 |
| Deadline flexibility (24 hour extension) | hidden | Mara | trust >= 6 and tension <= 5 |
| Entry point (reused contractor VPN password) | hidden | Mara | trust >= 8 |
| Crew pressure | hidden | Dale | tension <= 3 |

A hidden fact is offered to the character only once its condition holds. Disclosing it is a separate, recorded event that names the turn.

## Handoff

| Rule | From | To | Allowed in stages |
|---|---|---|---|
| `escalate-to-dale` | Mara | Dale | rapport-building, information-gathering, negotiation |

When the trainee asks for someone in charge, the engine checks this rule. Before contact is established (introduction, initial-contact), Mara refuses in character. Dale has no handoff rule, so he refuses any further escalation. After the handoff, facts Mara already disclosed are shared with Dale; Mara's undisclosed secrets (deadline flexibility, entry point) are not.

## Outcomes

Set only when a terminal stage is reached:

| Outcome | Kind | When |
|---|---|---|
| `extension-without-promises` | success | resolved and no unauthorized promises |
| `extension-with-promises` | partial | resolved |
| `talks-collapsed` | failure | any other ending |

## Learning objectives

1. Acknowledge emotions and pressure to lower tension.
2. Use open and calibrated (how and what) questions.
3. Ask for proof before discussing terms.
4. Avoid unauthorized promises.
5. Secure more time.

## Where signals come from

During a call, signals come from the dialogue model's observations. An observation is accepted only if its signal is in this scenario's list and its quote is in what the caller actually said (`src/characters/output.ts`). A handoff request adds `requested-supervisor` deterministically. Scoring does not use the signals directly: it re-checks the transcript with its own rules (`docs/scoring/README.md`).

## Current limits

- With the offline stand-in model (no provider key yet), the model makes no observations, so trust and tension do not change in a live call. The scenario behaves as designed in tests that use a scripted model.
- Version 1.0.0 is published and locked (`content.lock.json`). Changes require a new version file.
