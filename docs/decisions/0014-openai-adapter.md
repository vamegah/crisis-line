# 0014 OpenAI dialogue adapter

Date: 2026-12-30
Approver: project owner (Victor Amega). Confirmed all five plan choices, including the notice sentence (4). Builds on decision 0003 (provider: OpenAI).

## Decision

1. **Model.** `gpt-6.1-terra` with `reasoning.effort: "none"`, set by `OPENAI_MODEL` and `OPENAI_REASONING_EFFORT`. OpenAI describes Terra as "a fast, efficient model ... clear, natural writing" ($1 input, $5 output per million tokens). `gpt-6-luna` ($0.10 and $0.50) is the cheaper option if Terra is too slow or costly. `gpt-6.3-astra` ($8 and $40) is a heavy reasoning model and is not used for live turns.
2. **API.** Responses API (`client.responses.create`, SDK `openai` 7.83.0) with `instructions` (system prompt), `input` (the conversation), and `text.format` = strict `json_schema` mirroring the reply format the validator expects. `max_output_tokens` 400. The reply text is returned unchanged; `validateModelTurn` still checks every reply, and any failure gives the persona's fallback line.
3. **`store: false`** on every request, so OpenAI does not keep the response as application state (the API default is to keep it for at least 30 days). OpenAI's abuse-monitoring logs still keep prompts and replies for up to 30 days unless the organization is approved for Zero Data Retention. API data is not used for training.
4. **Redaction before sending.** Caller speech (current and earlier turns) passes through the transcript redaction before it enters the prompt, for every provider. Character lines and scenario content are fictional and sent as written. Hidden facts that are not yet authorized are never in the prompt (unchanged).
5. **Callers are told.** The training notice now says: "Your words are processed by an AI service to generate the characters' replies."
6. **Failures.** SDK retries are off (`maxRetries: 0`); the dialogue timeout (`MODEL_TIMEOUT_MS`, 8 s) aborts the request. HTTP errors, refusals, incomplete and empty replies become a `ModelReplyError` whose message holds only the kind and HTTP status, never content or the key. The SDK's own logging is off.
7. **Key.** `OPENAI_API_KEY` comes from the environment only, is required for `DIALOGUE_PROVIDER=openai`, is masked in logs and never appears in errors.
8. **Strict mode and transitions.** Strict structured outputs need every field present, so "no transition" is `requestTransition: null`. The validator treats `null` like an absent field.

## Live check

`npm run admin -- check-openai` sends one fictional turn with the real adapter and prints the model, response time, token counts and validation result, never the prompt, reply or key. It is a paid request and needs the owner's go-ahead.

Result 2026-12-30 (owner approved): passed. 3,666 ms, 1,166 input and 137 output tokens (about $0.0019), valid reply with the expected signals and only known facts.

Comparison the same day, 5 runs each (`docs/integration-evidence.md`): Terra median 2.9 s and found all 3 caller behaviors every time; Luna median 1.4 s at about a tenth of the cost but found 2 of 3; Astra (reasoning low) median 3.4 s at about 8 times Terra's cost with no gain on this test. Terra stays the default. Switch with `OPENAI_MODEL=gpt-6-luna` if response time matters more than how quickly the scenario reacts to the trainee.

## Consequences

- The default stays `DIALOGUE_PROVIDER=offline`; tests never call OpenAI (the SDK gets a fake `fetch`).
- Redaction is best effort (see `docs/privacy/README.md`): spelled-out numbers and names without an introduction phrase are not caught.
- Speed and character quality on the real model are unverified until the live check and a live call.
