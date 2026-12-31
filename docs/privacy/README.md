# Privacy: consent, what is stored, retention, deletion, redaction

Decisions: `docs/decisions/0001-baseline-decisions.md` (Q5) and `docs/decisions/0004-phase-5-privacy-choices.md`. This document describes behavior. It is not a claim of legal compliance.

## Consent (AC2.5)

After the training notice, the welcome greeting asks:

> To score your call, CrisisLine can save a text transcript with personal details removed, and your trainer can review it. No audio is recorded. To allow this, press 1 or say I agree. To continue without saving anything, press 2 or say no.

- The caller's first answer is the consent answer. It is not a scenario turn and is never sent to the model.
- Stop phrases and emergency phrases still work during the question.
- An unclear answer gets one repeat. A second unclear answer counts as "no".
- The decision is written to `consents` and `audit_log` (ids and method only) and sets the session's `consent_status`.
- After a reconnect or a handoff the question is not asked again.

## Data sent to OpenAI (decision 0014)

Only with `DIALOGUE_PROVIDER=openai`. For every character turn the server sends OpenAI the persona sheet, the scenario state, the facts the character may state right now, a summary of older turns, and the recent conversation. Caller speech is redacted first, with the same patterns as stored transcripts.

- Sent whether or not the caller agreed to a saved transcript: consent covers what CrisisLine stores, not what is needed to run the call. The training notice tells callers that an AI service processes their words.
- Never sent: the consent answer, stop and emergency phrases, hidden facts not yet authorized, the caller's phone number (from Twilio), trainee ids.
- Requests use `store: false`, so OpenAI does not keep the response as application state. OpenAI's abuse-monitoring logs keep prompts and replies for up to 30 days unless the organization has Zero Data Retention. OpenAI does not train on API data.
- Redaction is best effort: spelled-out numbers and names without an introduction phrase get through.

## What is stored

| Data | Without consent | With consent | Retention |
|---|---|---|---|
| Raw audio | never | never | n/a |
| Transcript turns (redacted) | not stored | `transcript_turns` | `TRANSCRIPT_RETENTION_DAYS` (30) |
| Session summary (engine state only, long calls) | not stored | `session_summaries` | `TRANSCRIPT_RETENTION_DAYS` (30) |
| Session record, lifecycle events, scenario events (no speech) | stored | stored | no purge yet (see limits) |
| Consent records | stored | stored | deleted with the trainee |
| Audit log | stored | stored | `AUDIT_RETENTION_DAYS` (90) |
| Score records (turn ids, no text) | `not_scorable` record | `scores` | `SCORE_RETENTION_DAYS` (365); deleted with the trainee |
| Trainee (random id plus caller key) | stored when `TRAINEE_KEY_SECRET` is set | same | deleted with the trainee |
| Trainee PIN (G13): 4-digit code and scrypt hash of the 4-digit PIN | stored when set with the CLI | same | until cleared; deleted with the trainee |
| Assignments (G6): cohort, scenario version, deadline, creator id | stored | stored | no purge (no personal data) |
| Tenants and settings (G10) | stored | stored | until changed with the CLI |
| Organization phone numbers mapped to tenants (G10; not personal data, shown masked in audit entries) | stored | stored | until unmapped |

Caller speech is never written to logs. The caller number is used once per call to compute the caller key and is never stored or logged. A browser call (decision 0018) has no number: its random per-visit identity (`client:browser_<hex>`) gets a key the same way, with a different input prefix, so each visit is a separate trainee. PIN digits are never stored, logged or written to events; the PIN step records only whether the trainee was linked by `pin` or `caller_number` (decision 0010).

## Encryption at rest (G9)

Transcript text and session summaries are encrypted with AES-256-GCM before they reach the database (`src/privacy/encryption.ts`, applied inside `buildApp`).

- Key: `TRANSCRIPT_ENCRYPTION_KEY`, base64 of 32 random bytes (`npm run admin -- generate-key`). Required at startup and never logged.
- Each value is stored as `enc:v1:<keyId>:<iv>:<tag>:<ciphertext>`. The associated data is `tenant|session|field`, so a value moved to another session or tenant fails to decrypt.
- Rotation: set a new `TRANSCRIPT_ENCRYPTION_KEY` and `TRANSCRIPT_ENCRYPTION_KEY_ID`, and list the old key in `TRANSCRIPT_ENCRYPTION_PREVIOUS_KEYS` (`id:base64`) until the data it encrypted has been purged (30 days by default).
- Not encrypted: session records, scenario events, consents, scores and the audit log. None of them hold speech.
- Limit: the key sits in the server's environment. Anyone with both the database and the environment can read the transcripts. A key vault depends on the hosting platform.

## Retention purge (AC7.4)

`RetentionService.purge` deletes transcript turns and summaries older than the transcript period, and audit entries older than the audit period, for one tenant, using that tenant's retention settings or the environment defaults (G10). The scheduled run covers the default tenant and every tenant row. It then writes a `retention.purge` audit entry with counts. The server runs it at startup and every `PURGE_INTERVAL_MS` (0 disables it).

## Trainee deletion (AC7.5)

`RetentionService.deleteTrainee(tenant, traineeId, actor)` deletes the trainee row, all their sessions, and every lifecycle event, scenario event, transcript turn, summary and consent record of those sessions. It writes a `trainee.deleted` audit entry with the trainee id and counts only. It refuses while any of the trainee's sessions is still live. There is no HTTP route yet; it arrives with RBAC in Phase 7.

## Audit log

`audit_log` is append-only by application convention: the code never updates it and deletes only through the retention purge. SQLite does not enforce this, so the log is not immutable (AC7.7). Entries hold actor, action, target ids, JSON details with ids and counts, and a correlation ID where one exists.

## Redaction (AC7.8)

`src/privacy/redact.ts` runs on every transcript line, trainee and character, before it is stored.

| Pattern | Replaced with | Example |
|---|---|---|
| Email address | `[email]` | `jordan@example.test` |
| Phone-like number: 7 or more digits, optionally split by spaces, dots, dashes or brackets | `[phone]` | `+1 (206) 555-0142` |
| Remaining runs of 4 or more digits | `[number]` | `99231` |
| Name after "my name is", "my name's", "call me" | `[name]` | `my name is jordan` |
| Capitalized name after "I am", "I'm", "this is" | `[name]` | `I'm Jordan` |

Known limits:

- Numbers spoken as words ("five five five, zero one four two") are not caught.
- Names without an introduction phrase ("Jordan here", "ask Priya") are not caught.
- Street addresses, company names, account names and dates are not caught.
- Speech recognition errors can split or merge words so a pattern no longer matches.
- Over-redaction: long numbers without separators (for example `$2000000`) become `[phone]`; character names after "this is" become `[name]`. Amounts written with commas (`$2,000,000`) are kept.
- Redaction applies to stored text only. The model still receives the caller's words during the call (decision 0003 data flow).

## Isolation (AC7.3, AC7.6)

Every query filters by `tenant_id`, taken from the dialed number and then the call's session for calls, or from the token for the dashboard (G10, decision 0011). The only reads without a tenant filter are the token lookup and the number and call lookups that establish the tenant. Tests cover 2 tenants, 2 trainees and 2 sessions on both the in-memory and SQLite stores. Conversation memory is keyed by session and is reloaded only from the same session's transcript.

## Past-call memory (AC7.6, decision 0017)

Off by default. With `PAST_CALL_MEMORY=true` (the explicit authorization AC7.6 asks for), a character may know how the same trainee's earlier calls in the same scenario went:
- what it uses: how many earlier calls, how each of the last 3 ended, and for the most recent the rubric behaviors shown and missed. A call without transcript consent has no score, so only how it ended is used;
- what it never uses: words from earlier calls, transcripts, summaries, or facts disclosed in them. Hidden facts still need authorizing again in the new call;
- where it comes from: the session and score records that already exist, read with the call's tenant and trainee. Nothing new is stored, so their retention and trainee deletion apply unchanged. Calls that ended on an emergency phrase are left out;
- who: only calls linked to a trainee (by caller number with `TRAINEE_KEY_SECRET`, or by PIN). Other calls have no memory;
- what the caller hears: the training notice adds "The characters may remember how your earlier practice calls went.";
- effect: the note goes into the character's prompt only. It does not change the scenario state, the facts the character may reveal, or the score.

The note is sent to the model provider as part of the prompt. It holds outcome words and rubric dimension titles from the scenario files, no personal data. Logs record only the number of earlier calls.
