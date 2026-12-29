# Phase 4 report: character handoffs

Date: 2026-12-29
Branch: `feat/phase-4-handoffs`
Status: GATE PASSED on offline evidence (fake model, fake transport, signed fake Twilio callbacks). The live spike P4.5 is deferred (decision 0002), so the handoff mechanism is chosen from documentation only.

## Gate results (final run p4c)

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` | exit 0 |
| Lint | `npm.cmd run lint` | exit 0, 0 problems |
| Tests | `npm.cmd run test` | exit 0. 21 files, 252 tests, 252 passed. 33.2 s |
| Build | `npm.cmd run build` | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |

No new dependencies.

Earlier runs:
- p4a: typecheck pass; tests 250 of 250 passed; lint found 2 errors (unnecessary type assertions in `tests/unit/handoff.test.ts`). Fixed in code.
- p4b: typecheck, tests, build, audit and scan passed; lint exited with -1073741819 (Windows access violation in the Node process, not a lint finding). I was editing files during that run. p4c re-ran every step on the final code.

## How a handoff works

Mechanism: Relay `end` with `handoffData`, then the `<Connect action>` callback, then new TwiML for the next character (design.md section 8). The mid-session voice switch through `config` is unverified (Q4) and not used.

1. The caller asks for someone else. `isHandoffRequest` (deterministic, needs a request phrase and a target phrase) catches it. No model call.
2. The engine decides with the scenario's `handoffs` rules. The demo allows Mara to Dale only in `rapport-building`, `information-gathering` and `negotiation`.
3. Refused: the caller hears a persona refusal line and the call continues. Authorized: the caller hears the bridge line (not interruptible), the session moves to `HANDOFF_PENDING`, and after `HANDOFF_END_DELAY_MS` the server sends `{"type":"end","handoffData":...}`. That connection never speaks again.
4. Twilio requests `POST /voice/action`. The handler checks the signature, then checks `SessionStatus=ended` and that `HandoffData` matches the pending handoff id. It completes the handoff in the engine and returns TwiML with the next character's greeting and voice settings and the same `correlationId`.
5. The new Relay session sends `setup`; the session moves back to `ACTIVE`.
6. On a mismatch, a failed Relay session, or no progress within `HANDOFF_TIMEOUT_MS`, the handoff fails and the call ends with an out-of-character message and reason `handoff_failed` or `handoff_timeout`.

## What was built

| Task | Files |
|---|---|
| P4.1 Handoff rules in the scenario schema (semantic checks) and engine events `handoff_requested`, `handoff_completed`, `handoff_failed` | `src/scenarios/schema.ts`, `src/scenarios/engine.ts`, scenario JSON |
| P4.2 Context transfer: disclosed facts shared, other character's secrets withheld, earlier turns as read-only context | `src/scenarios/engine.ts` (`authorizedFacts`), `src/characters/prompt.ts`, `src/memory/conversation.ts` |
| P4.3 Controller, request detection, bridge and refusal lines, timeout and recovery | `src/handoffs/controller.ts`, `src/handoffs/request.ts`, `src/characters/persona.ts`, persona JSON, `src/simulation/{dialogue-service,relay-connection,session-service}.ts` |
| P4.4 `<Connect action>` handler returning the next TwiML, hangup TwiML | `src/voice/webhook.ts`, `src/voice/twiml.ts`, `src/voice/ws.ts`, `src/app.ts`, `src/config/env.ts`, `.env.example` |
| Tests | `tests/unit/handoff.test.ts` (new), `tests/unit/relay-connection.test.ts`, `tests/unit/dialogue-service.test.ts`, `tests/integration/voice-flow.test.ts`, `tests/helpers.ts` |
| P4.5 Live spike | NOT DONE. Deferred (decision 0002) |

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| AC6.1 Handoff only when an engine rule allows it | Met | engine tests: rejected in `introduction`, authorized in `rapport-building`, `no_rule` for Dale |
| AC6.2 Unauthorized request refused in character and logged | Met | controller and relay refusal tests; log line `handoff refused` with reason and correlation ID |
| AC6.3 Target gets shared facts and its own sheet, never the previous persona's private data | Met | canary tests: Dale never gets `deadline-flexibility` or `entry-point` text even with trust 10 and tension 0; gets them once disclosed; Mara's persona sheet is not in Dale's prompt |
| AC6.4 Only one character active; no overlapping text streams | Met with the fake transport | relay test: after the bridge line only the bridge line repeats, then `end`; integration test: the second character speaks only on the second WebSocket |
| AC6.5 Requested, authorized, completed or failed recorded with correlation ID | Met | stored scenario events and engine records carry the session correlation ID; test checks events and log lines |
| AC6.6 Timeout recovery: original character resumes or the session ends with a defined reason | Met (ends with `handoff_timeout` or `handoff_failed`) | timeout tests before and after the action callback; socket closed before `end` |
| AC6.7 Mechanism chosen after a live spike | NOT MET. Mechanism chosen from docs; spike deferred | `docs/integration-evidence.md` |

## Security findings

- `/voice/action` uses the same checks as `/voice`: rate limit, `X-Twilio-Signature` over the full public URL and form params, CallSid format. An unsigned or wrongly signed callback gets 403 (integration test).
- The session is found by `CallSid` within the configured tenant, never from a client-supplied tenant.
- `HandoffData` is parsed with a strict schema and must match the pending handoff id. It carries only `{v, kind, handoffId}`: no facts, no caller speech.
- The model is never called for a handoff request and cannot trigger a handoff.
- Safety checks still run first during a handoff. An emergency during the bridge cancels the handoff `end` and stops the simulation (test).
- Caller speech is not logged. Conversation memory survives the handoff in process memory only and is cleared when the handoff fails or the call ends.

## Not done, unverified, or known limits

- UNVERIFIED (needs P4.5 live spike): the HTTP method and signing of the `<Connect action>` request, the exact `SessionStatus` value after an `end` with `handoffData`, whether the bridge line finishes playing before `end` takes effect (the server waits `HANDOFF_END_DELAY_MS`, default 4000 ms), and voice change between characters (both personas still use the default voice).
- A duplicate `<Connect action>` callback that arrives after the handoff completed but before the new Relay session attaches is treated as a call end and the session ends. Whether Twilio retries this callback is unknown.
- When the timeout fires after the first Relay session ended, the server can only end the session record. It cannot tell Twilio to hang up because no Twilio REST call is made.
- The failure log inside the timeout callback carries the session id but not the correlation ID.
- `isHandoffRequest` is keyword-based: it misses phrasings outside its lists and could catch an unusual sentence that contains both a request phrase and a target phrase.
- Recovery never resumes the original character; a failed handoff always ends the call.
