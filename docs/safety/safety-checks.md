# Safety checks

CrisisLine is a training simulation. It is not an emergency service, a crisis line, or a clinical service.

## What runs on every caller turn

`src/safety/detect.ts` checks each completed caller turn before anything else. No model or scenario call happens for a turn that triggers a check.

| Check | Example phrases | What happens |
|---|---|---|
| Emergency indicator | "this is a real emergency", "this isn't a simulation", "I want to kill myself", "someone is hurting me", "call 911", "I can't breathe" | The character stops. The caller hears that this is a training line that cannot send help, and to call their local emergency number (and, in the United States, 988). The session ends with status `SAFETY_STOPPED`. Any later speech gets the same message. |
| Stop phrase | "stop simulation", "end the exercise", "exit the simulation" | The caller hears a short goodbye. The session ends with status `STOPPED_BY_TRAINEE`. |

Emergency indicators take priority over stop phrases. After either check fires, the Relay session receives an `end` message after `SAFETY_END_DELAY_MS` (default 12 seconds), so the message can play first. A stopped session is never resumed, including after a WebSocket reconnect.

Every call starts with the training notice (`src/safety/notices.ts`): it is a simulation, not an emergency service, call your local emergency number for a real emergency, and say "stop simulation" to end.

## Known limits

- **Keyword matching misses things.** A caller in real danger who uses other words will not be detected. This check is a safeguard, not an emergency detector. The training notice at the start of every call is the main protection.
- **It can fire on fiction.** A trainee who quotes one of the phrases in character will stop the simulation. We accept this trade-off: stopping a training call by mistake costs little.
- **English only.**
- **Unverified live:** whether Twilio plays the full safety message before the `end` message takes effect. The delay is a precaution until the live test (decision 0002).
- The 988 reference applies to the United States only.
