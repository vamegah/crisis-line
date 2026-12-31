# 0016 Sentence-by-sentence streaming of character replies
Date: 2026-12-30
Approver: project owner (Victor Amega). Approved the plan in `docs/implementation/plans/sentence-streaming.md` (open question Q22).

## Context
Judging criterion 1 asks whether the project handles latency well. Until now the caller heard nothing until the whole model reply had arrived and passed validation: the model alone took a median 2,928 ms in our check, before text-to-speech starts. Twilio recommends streaming text tokens as soon as they are available (Conversation Relay WebSocket messages, "Text tokens message", read 2026-12-30).

## Decision
1. **Switch.** `DIALOGUE_STREAMING=true|false`, default `false`, until a paid live check passes. With it off, behavior is unchanged, including the prompt and the schema key order.
2. **Order.** With streaming on, the prompt and the OpenAI schema (`NPC_TURN_SCHEMA_SPEECH_LAST`) put `speech` last. Structured Outputs "emits keys in the order they appear in the schema" (OpenAI structured-outputs guide, "Key ordering", read 2026-12-30).
3. **Fields before speech.** `TurnStreamReader` reports the fields as soon as `speech` starts. `validateTurnFields` checks them: schema, and every declared fact must be authorized now. A failure means nothing is spoken and the caller hears a fallback line. If the fields are missing or `speech` is not last, the reply is not streamed and is checked whole, as before.
4. **Each sentence before it is spoken.** `SpeechGate` checks every complete sentence against the text spoken so far: length (`persona.maxSpeechChars`), leak phrases of undisclosed facts, content policy (links, phone numbers, "this is not a simulation"), and a repeat check on the first sentence. A passing sentence is sent as `text` with `last: false`; the reply ends with `text` `last: true`. A sentence ends at `.`, `!` or `?` followed by a space and a word that does not start in lower case; common abbreviations and initials do not end a sentence.
5. **Partial replies.** If a later sentence fails, the model stream is cancelled and the reply stops there. A spoken sentence cannot be taken back, so the scenario records only the spoken text: facts stated in it count, while declared facts and transition requests count only when the reply completed. A stop (other than an interruption) is logged and counted as `model_streams_stopped`.
6. **Second check.** A completed streamed reply is also run through `validateModelTurn` for the log only.
7. **Interruptions.** WebSocket messages are handled one at a time, so an `interrupt` would wait for the whole reply. `RelayConnection.preview` sees every message on arrival and cancels the running model request on `interrupt`; the queued copy then cuts the stored line to what the caller heard, as before.
8. **Timeouts.** `MODEL_TIMEOUT_MS` (8 s) bounds the wait for the first sentence. `MODEL_TURN_MAX_MS` (default 15 s, 1 to 60 s) bounds the whole reply.
9. **Adapter.** `OpenAIDialogueModel.stream()` sends `stream: true` and yields `response.output_text.delta` text. It throws a content-free `ModelReplyError` on refusal, `response.failed`, `response.incomplete`, error events, HTTP errors, and a stream that ends without `response.completed` (text deltas do not prove completion, per the same guide).
10. **Latency metric.** Measured to the first sentence sent.

## Alternatives rejected
- **Stream raw tokens straight to Twilio, as in the hackathon tutorial.** Text would be spoken before any check, so hidden facts or links could reach the caller.
- **Keep waiting for the whole reply and use a faster model.** `gpt-6-luna` was about twice as fast but found 2 of 3 caller behaviors (decision 0014).

## Consequences
- Live API check 2026-12-30 (5 runs, `docs/integration-evidence.md`): all checks passed; median time to the first sentence 2,373 ms against 2,680 ms for the whole reply. The saving is 160 to 340 ms, because most of the wait comes before the first token and the fields come before the speech. All three caller behaviors were found in 3 of 5 runs, against 5 of 5 with `speech` first; five runs are too few to call that a real difference. Streaming therefore stays off by default. Turn it on for a call only if a live phone test shows the earlier start is audible.
- UNVERIFIED until a live call: how soon Conversation Relay starts speaking after the first sentence, whether one sentence per `text` message sounds smooth, and that an empty `text` with `last: true` after an interruption is harmless.
- More code on the safety path, covered by offline tests of the reader, the field and sentence checks, the service, the relay, the adapter and a full call over the WebSocket.
