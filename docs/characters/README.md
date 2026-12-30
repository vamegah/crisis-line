# Characters (NPC personas)

All characters are fictional. Persona sheets live in `characters/<character-id>.json` and are validated at startup (`src/characters/persona.ts`). Every scenario character must have exactly one persona, and every persona must belong to a scenario character.

| Character | Role | Style |
|---|---|---|
| Mara Voss | Gray Tide negotiator, opens the call | Calm, clipped, cold when pushed. Warms when heard. |
| Dale Pruitt | Gray Tide crew lead, handoff target | Blunt, loud, impatient. Talks in deals. |
| Renee Holloway | Cobalt Ridge customer, opens the call (G7) | Fast, angry, sarcastic when brushed off. Reasonable once heard. |
| Gus Ferreira | Co-account holder, handoff target (G7) | Calm, precise, quotes amounts. Ready to cancel. |
| Owen Marsh | Brightline account manager, opens the call (G7) | Friendly but careful, defensive about numbers. |
| Helena Cruz | Brightline legal counsel, "escalate to legal" target (G7) | Formal, precise, never admits fault. |
| Marcus Reed | Kestrel Lane operations manager, opens the call (G7) | Talks fast, jumps between ideas, calms with clear tasks. |
| Dana Whitfield | Kestrel Lane VP Operations, handoff target (G7) | Direct, brief, wants status, owners and an update time. |

Scenario docs: [ransomware](../scenarios/harbor-freight-ransomware.md), [hostile customer](../scenarios/cobalt-ridge-billing-dispute.md), [supplier crisis](../scenarios/brightline-contaminated-batch.md), [incident command](../scenarios/kestrel-lane-outage-bridge.md).

## Writing personas without code (G11)

Scenario Authors can write personas in the dashboard's Drafts view with a form, next to the scenario and rubric JSON. Every save is checked with the same rules as startup. Finished drafts are exported with the CLI and published (decision 0012, `docs/dashboard/README.md`).

## What a persona controls

Speaking style, traits, motivations, concerns, goals, emotional presentation, communication preferences, dialogue constraints, and fixed lines for fallback, clarification, silence and endings. Optional voice settings (`ttsProvider`, `voice`, `language`) are empty until voices are checked against Twilio's list.

## What a persona does not control

What the character knows. Knowledge comes from the scenario's facts (`knownBy`) and the engine's disclosure rules. The prompt lists only facts the active character may state right now.

## How a turn works

1. Safety check (stop phrase or emergency) runs first. No model call.
2. Unintelligible speech gets a clarification line. "Repeat that" or "slow down" repeats the last line. No model call, no state change.
3. The prompt is built from the persona, the scenario state, the authorized facts and the recent turns (`src/characters/prompt.ts`).
4. The model reply is validated (`src/characters/output.ts`): JSON shape, length, unauthorized facts (declared or caught by leak phrases), content policy, exact repeats.
5. Observations become scenario signals only if the signal is in the scenario vocabulary and the quote is really in what the caller said.
6. Disclosures and transition requests are passed to the engine, which accepts or rejects them.
7. If anything fails, the caller hears a persona fallback line. After `MODEL_MAX_CONSECUTIVE_FAILURES` failures in a row, the call ends with a plain technical message.

## Handoffs

Each persona has a `handoff` block: a `bridgeLine` spoken when it hands the call over, `refusalLines` for refused requests, and a `greeting` spoken when it takes the call over.

A request such as "Can I speak to your boss?" is detected without the model, right after the repeat check in step 2. The scenario engine decides whether it is allowed. After a handoff the new character gets:

- its own persona sheet only,
- facts it knows, plus facts already disclosed in the call,
- the earlier turns as read-only context in the system prompt.

It never gets the previous character's undisclosed secrets. Full flow and limits: `docs/implementation/phase-reports/phase-4.md`.

## Current limits

- The OpenAI adapter is built (`src/adapters/model/openai.ts`, decision 0014), tested offline with a fake, and passed one live check (valid in-character reply in 3.7 s); it is on with `DIALOGUE_PROVIDER=openai`. Without it the server runs an offline stand-in that gives fixed holding lines and does not understand the caller. Tests use a scripted fake.
- Voices (G8): scenario version 1.1.0 gives Mara `en-US-Neural2-F` and Dale `en-US-Neural2-D` (Google, from Twilio's voice list; `docs/integration-evidence.md`). Version 1.0.0 keeps the default voice. The G7 characters have their own Google Neural2 voices: Renee C, Gus J, Owen A, Helena E, Marcus I, Dana G (all `en-US-Neural2-*`, from the same verified list). Persona sheets for a new scenario version live in `characters/<id>@<version>.json`, so published sheets are never edited. How the voices sound on a phone line is unverified until a live call.
- Persona consistency and dialogue quality depend on the real model and cannot be verified until one is connected.
- Leak phrases are a deterministic backstop and can reject a harmless line (for example "No extension." from Mara). The caller then hears a fallback line.
- Conversation history is kept in memory only, at most 20 turns, and is lost on restart.
