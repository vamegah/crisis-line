# 0010 Call setup: notice, PIN and scenario menu

Date: 2026-12-30
Approver: project owner (Victor Amega). Approved from the G6/G13 plan: notice first, then PIN, then menu; PIN format (a); 10 failed PIN entries per caller per hour; PIN entry off by default.

## Context

Decision 0009 (Q15, Q16) accepted a key-press scenario menu "during the opening notice" and an optional PIN after the notice. The notice is the Conversation Relay welcome greeting and cannot be interrupted (decision 0008). Once Relay has started, the scenario and the opening voice are fixed, so a menu inside Relay cannot change them. A salted scrypt hash also cannot be looked up by the PIN alone.

## Decision

1. **Order.** When a call needs a PIN or menu step, the notice is spoken by a plain `<Say>` first, outside any `<Gather>`, so a key press cannot cut it off. Then the optional PIN `<Gather>`, then the menu `<Gather>`, then `<Connect><ConversationRelay>` with the consent question as its greeting. This refines "during the opening notice" to "right after it".
2. **No steps, no change.** With `PIN_ENTRY_ENABLED=false`, one menu entry and no single open assignment, the call gets exactly the pre-G6 TwiML (notice and consent question as the Relay greeting).
3. **PIN format (a).** The CLI generates 8 digits: a 4-digit trainee code (unique per tenant, used for lookup) and a 4-digit PIN (stored as a scrypt hash, N=16384, r=8, p=1, 16-byte salt). The caller types all 8 and presses #. An unknown code still runs scrypt, so a miss takes as long as a wrong PIN. Rejected (b), a keyed HMAC of a random PIN, because it drops scrypt.
4. **Attempts.** 3 attempts per call; after the third failure the call continues unlinked (Q16). No input links by caller number as before. A valid PIN wins over the caller-number link. After 10 failed entries per caller key per hour (in memory, per process) the PIN step is skipped for that caller and the number link applies.
5. **Menu.** `SCENARIO_MENU` lists published `id@version` entries in key order (at most 9); startup fails if an entry is not loaded or not published. Unset means the default scenario only. No input or a wrong key repeats the menu up to twice, then the first entry starts. A trainee with exactly one open, not yet completed assignment skips the menu.
6. **State.** The session is created at the voice webhook as before. Scenario and trainee chosen during setup are written by `updateSessionSetup`, which only applies while the session is `CREATED`; `save` never changes them. Each choice is a `session.setup` lifecycle event naming the method and scenario, never the digits.
7. **Assignments.** `POST /api/assignments` and `GET /api/assignments`. Trainers only for cohorts they belong to; Tenant Admins for any cohort in their tenant; Trainees read their own progress. A repeat of the same cohort, scenario version and due time returns the existing assignment. Completion is worked out when read: a session of the trainee on that version, with a scenario outcome, that ended by the deadline.

## Consequences

- The notice is read in Twilio's default `<Say>` voice when setup steps run, not the character voice. The captioned video cut (decision 0008) may need a new look if the demo uses the menu.
- Call start takes longer: about 6 seconds if the PIN prompt times out, plus the menu.
- Saying "stop simulation" only works once Relay starts; during the key-press steps the caller can hang up.
- Each call makes more webhook requests (up to 3 PIN and 3 menu callbacks). `RATE_LIMIT_PER_MINUTE` (default 30 per client IP) applies to all of them; Twilio's requests may share addresses, so raise it if several calls start at once.
- A 4-digit PIN is weak on its own. The per-call and per-hour limits slow guessing but do not stop a determined caller with many numbers.
- UNVERIFIED until a live call: that `<Gather>` action requests carry `X-Twilio-Signature` (the routes reject unsigned requests either way), how `<Say>` sounds, and the real timing.
