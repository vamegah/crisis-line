# Plan: sentence-by-sentence streaming of character replies (Q22)
Status: PROPOSED 2026-12-30. Not approved; no code written. Approval turns this into decision 0016.

## Why
Judging criterion 1 asks whether the project handles latency well. Today the caller hears nothing until the whole model reply has arrived and passed validation: the model alone took a median 2,928 ms in our check (`docs/integration-evidence.md`), before text-to-speech starts. Twilio recommends streaming text tokens as soon as they are available to reduce latency (Conversation Relay WebSocket messages, "Text tokens message", read 2026-12-30), and the hackathon's OpenAI tutorial part 2 does the same.

## Verified facts this plan depends on
| Fact | Source (read 2026-12-30) |
|---|---|
| A `text` message with `last: false` is spoken while more tokens follow; `last: true` ends the reply. Tokens must not be trimmed. | twilio.com/docs/voice/conversationrelay/websocket-messages |
| Strict Structured Outputs emit keys in the order they appear in the schema. | developers.openai.com/api/docs/guides/structured-outputs, "Key ordering" |
| Streaming sends `response.output_text.delta` events. Text deltas and `response.output_text.done` do not guarantee the response completed; check the final response. | Same guide, streaming example; tutorial "Add Token Streaming and Interruption Handling" (twilio.com blog) |
| The caller's interruption arrives as `interrupt` with `utteranceUntilInterrupt`; we already cut the stored line to what was heard. | WebSocket messages page; `DialogueService.noteInterrupted` |

UNVERIFIED until a live call: how quickly Conversation Relay starts speaking after the first sentence arrives, and whether sending one sentence per `text` message sounds smooth with our voices.

## The safety problem
Every reply is checked before it is spoken (`validateModelTurn` in `src/characters/output.ts`): unauthorized fact disclosures (declared and by leak phrase), policy patterns (links, phone numbers), length, and repeats. Streaming means speaking before the whole reply exists, and a spoken sentence cannot be taken back. The plan keeps "check before speaking" at the level of each sentence.

## Design
1. **Schema order.** Move `speech` to the end of `NPC_TURN_SCHEMA`: `observations`, `discloseFacts`, `requestTransition`, then `speech`. The structured fields arrive first.
2. **Gate on the structured fields.** When the stream reaches `"speech"`, parse the fields before it and check them: every declared fact must be authorized now, and the transition must be legal. If they fail, nothing has been spoken: speak a fallback line, as today.
3. **Sentence buffer.** An incremental reader decodes the JSON string value of `speech` (escapes included) and splits it at sentence ends (`.`, `!`, `?` followed by a space or the end). Each complete sentence is checked, then sent as `{ type: 'text', token: sentence + ' ', last: false }`.
4. **Per-sentence checks.** Leak phrases (a phrase of an unauthorized fact fails the sentence), policy patterns, and the running length against `persona.maxSpeechChars` (stop at the last sentence that fits). Repeat check: the first sentence must not equal the first sentence of the previous line.
5. **When a later sentence fails.** Stop sending, send `{ token: '', last: true }`, record only what was sent, and log the reason. The scenario state uses the spoken part only: leak-phrase disclosures count only for sent sentences.
6. **Finish.** When the stream ends and the final response is `completed`, run the full `validateModelTurn` on the whole reply as a second check for logs and metrics, then apply the turn to the scenario state exactly as today, using the text that was spoken. If the scenario ends, the closing line follows as one more sentence before `last: true`.
7. **Timeouts.** `MODEL_TIMEOUT_MS` (8 s) becomes the time allowed until the first sentence is ready. A new cap, `MODEL_TURN_MAX_MS` (default 15 s), ends a reply that keeps streaming.
8. **Interruptions.** If the caller interrupts while the model is still streaming, abort the model request and send nothing more. The stored line is what Relay reports as heard, as today.
9. **Switch.** `DIALOGUE_STREAMING=true|false`, default `false` until the live check passes. The offline stand-in and the fake model get a streaming form for tests.

## Files
| File | Change |
|---|---|
| `src/characters/dialogue-types.ts` | Add optional `stream(input, signal): AsyncIterable<string>` to `DialogueModel` (raw text deltas). Domain stays free of network code. |
| `src/characters/stream-reader.ts` (new) | Pure incremental JSON reader: returns the structured fields once complete and then speech sentences. |
| `src/characters/output.ts` | Split the checks: `validateTurnFields` (before speech) and `validateSentence` (per sentence). `validateModelTurn` stays for the whole reply. |
| `src/adapters/model/openai.ts` | Schema key order; `stream()` with `stream: true`, yielding `response.output_text.delta`; fails on `response.failed`, `response.incomplete`, refusal or error events; checks the final status. |
| `src/adapters/model/offline.ts`, test fakes | Streaming forms. |
| `src/simulation/dialogue-service.ts` | `streamTurn()` next to `handleTurn()`; same state handling. |
| `src/simulation/relay-connection.ts` | Sends sentences as they arrive; abort on interrupt; latency metric measured to the first sentence sent. |
| `src/config/env.ts`, `.env.example`, `deploy.yml` | `DIALOGUE_STREAMING`, `MODEL_TURN_MAX_MS`. |
| Decision 0016, `docs/integration-evidence.md`, `docs/architecture.md` | Record the change and the sources. |

No store schema change. No change to scoring, tenant isolation or retention.

## Tests (all offline)
- Stream reader: escapes, a sentence split across many deltas, abbreviations such as "Mr." (kept as one sentence where possible), an empty `speech`, a stream cut off in the middle.
- Fields fail before speech: nothing is sent and the fallback line is spoken.
- First sentence leaks a hidden fact: nothing is sent, fallback spoken. Second sentence leaks: first sentence sent, then `last: true`, and the state records only the first sentence, without the disclosure.
- Policy pattern and length limit mid-reply; repeat check on the first sentence.
- Interrupt while streaming aborts the model request (fake model asserts it saw the abort) and no later `text` is sent.
- Timeout before the first sentence: fallback line. Turn cap: reply stops, partial line recorded.
- Handoff, safety stop and scenario closing paths still never overlap (AC6.4).
- The existing full-call test passes with streaming on and off.
- Latency metric: time to first sentence is reported.

## Live check (paid, needs approval)
A few `check-openai` runs with streaming, recording time to first sentence and whether the replies still pass, then one phone call once the number exists. Expect a few cents of OpenAI usage.

## Risks
- Moving `speech` after the structured fields may change reply quality. The live check compares signals found and replies passing.
- A model that writes the whole reply as one long sentence gains little. The prompt will ask for short sentences.
- Partial replies: a reply cut after a failed sentence may sound abrupt. It is logged and counted as a model failure in metrics.
- More code on the safety path. Mitigated by the per-sentence checks, the final full check, and the off switch.

## Size
About 1.5 to 2 days including tests, then the live check.
