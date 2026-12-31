# 0017 Past-call memory
Date: 2026-12-30
Approver: project owner (Victor Amega). Asked for characters that remember past conversations (a Track 2 suggestion on the contest page) and chose the recommended option for all five questions (open question Q25, task M1).

## Context
Requirement AC7.6 says cross-session memory is off by default and needs explicit authorization. Track 2 suggests a character that remembers past conversations. Twilio Conversation Memory is a deferred enterprise item (R13) and is not used.

## Decision
1. **What is remembered: facts only (choice 1a).** How many earlier calls the trainee made in the same scenario, how each of the last 3 ended, and for the most recent the rubric dimensions shown and missed. Never words from earlier calls, transcripts, summaries, or facts disclosed in them.
2. **How far back: the last 3 calls (choice 2),** newest first, the most recent in detail, plus the total count.
3. **Authorization: a setting plus a notice (choice 3a).** `PAST_CALL_MEMORY=true|false`, default `false`, is the explicit authorization. When it is on, the training notice adds: "The characters may remember how your earlier practice calls went." No per-call opt-out.
4. **Words only (choice 4).** The note goes into the character's system prompt. It changes nothing in the scenario engine, the facts the character may reveal, or the score, so scores stay comparable across calls.
5. **Trainee-linked calls only (choice 5).** The trainee comes from the caller number (`TRAINEE_KEY_SECRET`) or a PIN. Calls without a trainee have no memory.
6. **Source.** Built when the first model turn of a call needs it, from the tenant's own session records for that trainee and scenario id (any version) that have ended, and the latest score of each (a re-score supersedes). Nothing new is stored, so existing retention and trainee deletion apply.
7. **Left out.** Calls that ended on an emergency phrase (`SAFETY_STOPPED`, `emergency_indicator`), so a character never brings up a call where someone may have been in real distress.
8. **Logging.** Only the number of earlier calls is logged, never the note. If the records cannot be read, the call continues without memory.

## Alternatives rejected
- **Quotes from earlier calls (choice 1b).** Richer, but it would send earlier caller speech to the model provider and depend on consent in both calls.
- **Changing the starting scenario state (for example lower trust after a failed call).** Would make scores depend on history.
- **A key-press opt-out on every call (choice 3b).** Longer call setup.

## Consequences
- The prompt now contains outcome words and rubric dimension titles from the scenario files. They hold no personal data and go to the model provider like the rest of the prompt.
- Calls without transcript consent still count, by how they ended (they have no score).
- Live API checks 2026-12-30 (`docs/integration-evidence.md`): with the note alone, 0 of 5 first replies mentioned the earlier calls. So the first reply of a call also gets one rule: show briefly, in character, that the character remembers the caller and how the last call went, without quoting them (`FIRST_REPLY_MEMORY_RULE`). With it, 5 of 5 did, and every reply still passed all checks.
- Not yet heard on a live call: whether the reference sounds natural.
