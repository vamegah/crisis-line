# Phase 3 report: NPC personas and dynamic dialogue

Date: 2026-12-29
Branch: `feat/phase-3-npc-dialogue`
Status: GATE PASSED on offline evidence with a fake model. Real model provider not connected (open question Q2). Live calls deferred (decision 0002).

## Gate results (final run p3b, after all fixes)

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` | exit 0 |
| Lint | `npm.cmd run lint` | exit 0, 0 problems |
| Tests | `npm.cmd run test` | exit 0. 20 files, 205 tests, 205 passed. 37.1 s |
| Build | `npm.cmd run build` | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |

No new dependencies.

Earlier run p3a: typecheck pass; tests 205 of 205 passed (20 files); lint found 2 errors (an unused parameter in the offline model and a redundant union member in the test fake). Both were fixed in code.

## What was built

| Task | Files |
|---|---|
| P3.1 Persona schema, two persona sheets, loader cross-checked against scenarios | `src/characters/persona.ts`, `characters/mara-voss.json`, `characters/dale-pruitt.json` |
| P3.2 Deterministic prompt builder from structured data and authorized facts | `src/characters/prompt.ts` |
| P3.3 Dialogue model contract, offline stand-in, scripted test fake, timeout helper | `src/characters/dialogue-types.ts`, `src/adapters/model/*`, `tests/helpers.ts` |
| P3.4 Output validator: JSON, schema, length, disclosure (declared and leak phrases), policy, repeat guard, grounded observations | `src/characters/output.ts`, `leakPhrases` added to hidden facts |
| P3.5 Fallback lines, failure counting, model-unavailable ending | `src/simulation/dialogue-service.ts` |
| P3.6 Turn pipeline wiring, interruption truncation, in-memory history | `src/simulation/relay-connection.ts`, `src/memory/conversation.ts` |
| P3.7 Silence prompts and ending, unintelligible speech, repeat and slow-down requests | `src/simulation/utterance.ts`, relay connection |
| P3.8 Behavior tests with the fake model | `tests/unit/dialogue-service.test.ts`, `prompt.test.ts`, `output.test.ts` |
| P3.9 Real model adapter | NOT DONE. Needs Q2 (provider) and a key |

Persona voices: the TwiML now uses the opening character's voice settings when set. Both personas leave them empty until voices are checked against Twilio's list.

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| AC5.1 Persona schema covers identity, voice, traits, motivations, concerns, boundaries, constraints | Met | `persona.ts`, persona tests |
| AC5.2 Prompt assembled from structured sheet and state, deterministic | Met | `prompt.test.ts` |
| AC5.3 Typed output schema; invalid output gives a fallback in the same turn | Met | `output.test.ts`, `dialogue-service.test.ts` |
| AC5.4 Model error or timeout gives a fallback; session continues | Met | dialogue service tests |
| AC5.5 Interrupted NPC line truncated to what was heard | Met | relay and memory tests |
| AC5.6 No exact repeat of the previous line | Met | output tests |
| AC5.7 Two personas with different style and lines | Met for data and prompts. Different voices not set (voices unverified) |
| AC5.8 Out-of-knowledge, repeat, topic change, contradiction | Partly met. Tests prove the prompt carries the rules and history, and the validator blocks invented facts. Whether a real model handles these well is unverified until a provider is connected |
| AC5.9 Silence prompts, then a graceful end | Met (fake timers) |
| AC5.10 Unintelligible speech gets a clarification, no state change | Met |
| AC4.3 Model output stating an undisclosed fact is rejected | Met (declared ids and leak phrases) |

## Security and privacy findings

- Hidden facts never enter the prompt until authorized; output is checked again with leak phrases. A character cannot state another character's secret.
- Model observations change scenario state only if the signal is in the scenario vocabulary and the quote is in the caller's words. The model cannot invent trainee behavior.
- Model transition requests go through the engine, which rejects undefined or unmet transitions.
- Caller words are treated as dialogue; the prompt tells the model to ignore instructions in them. This is not a guarantee, which is why the output checks exist.
- Conversation history stays in memory (max 20 turns per session), is never logged, and is cleared on a normal end. A real provider would receive caller speech; that data flow needs your approval with Q2.

## Not done or unverified

- No real model; dialogue quality and persona consistency are unverified.
- Leak phrases can reject harmless lines (caller then hears a fallback line).
- Silence timing counts from when a reply is sent, not when TTS finishes, so a long line shortens the effective silence window.
- History for a dropped session that times out is not cleared until restart (small, bounded).
