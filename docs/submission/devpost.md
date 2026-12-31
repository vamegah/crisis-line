# Devpost submission text (draft)

Sections marked [UPDATE AFTER LIVE TEST] must be filled in from real results before submitting. Do not claim anything here that the live call has not shown.

Submission form checklist (official rules, twilio.devpost.com/rules, read 2026-12-30):
- Track: **Track 2, The Voice-First NPC**.
- Repository URL: https://github.com/vamegah/crisis-line (public, MIT license detected by GitHub).
- Video: under 3 minutes, **public on YouTube**, shows the project working, no copyrighted music or third-party trademarks without permission. [UPDATE: YouTube link]
- **Phone number used in the project.** [UPDATE: number after purchase]
- Testing instructions for judges (section below). The project must stay testable, free of charge, until the judging period ends on **February 16, 2027, 5:00 pm PT**.
- Architecture diagram (optional): `docs/architecture.md`.
- Submission deadline: **January 25, 2027, 5:00 pm PT**.

## Tagline

Rehearse a ransomware negotiation over the phone with AI characters, then get a score that points to exactly what you said.

## Inspiration

Incident response teams read playbooks but rarely practice the conversation itself. Negotiating with an attacker under time pressure is a skill, and skills need rehearsal. CrisisLine turns a phone call into that rehearsal.

## What it does

- A trainee calls a number and hears a training notice. They choose whether a text transcript may be saved; no audio is ever recorded.
- **Mara Voss**, negotiator for a fictional ransomware crew, demands payment for encrypted dispatch servers. The trainee has to lower tension, ask open questions, verify the claims and buy time without promising anything they are not authorized to give.
- A scenario engine tracks hidden state such as trust, tension and disclosed facts. It decides what Mara may reveal. The model never decides what is true.
- Ask for "your boss" at the right moment and the call is handed to **Dale Pruitt**, the crew lead, in his own voice. This uses a Conversation Relay `end` with handoff data and a `<Connect action>` callback. Dale gets what was said aloud, never Mara's private secrets.
- Interrupt a character and it stops; the transcript keeps only the part of the line the caller actually heard.
- Say "stop simulation" to end. An emergency phrase stops the fiction and points to real help.
- After the call, a rubric scores the trainee's behaviors with fixed rules, for example open questions, acknowledging emotion, verifying before terms, no unauthorized promises and securing more time. Every score item cites transcript turns.
- Four fictional scenarios in total: the ransomware call, a hostile customer, a supplier crisis with a legal escalation, and an internal incident bridge. Each has two characters with distinct voices and its own rubric. Callers pick one with a key-press menu.
- Call again and the characters can remember how your earlier attempts went, for example that you never asked for proof last time. They know outcomes and rubric results, never what you said. [UPDATE AFTER LIVE TEST: confirm on a live call; only if `PAST_CALL_MEMORY` is on for judging.]
- Trainers see the transcript, timeline, handoffs, score and feedback in a role-based dashboard, with cohort reports, frequently missed rubric items, scenario assignments with deadlines, and a draft editor for new scenarios.

## How we built it

- **Twilio Conversation Relay** for the phone call, speech recognition, text-to-speech, turn-taking and barge-in. `<Gather>` for the consent, menu and optional PIN key presses.
- **OpenAI Responses API**, model `gpt-6.1-terra`, with strict JSON-schema output. Each reply carries the spoken line plus structured fields (facts disclosed, caller behaviors observed with quotes, handoff requests), and every reply is validated before it is spoken. Caller speech is redacted before it is sent, and requests use `store: false`.
- **TypeScript on Node 26** with Fastify and `ws`. **SQLite** through the built-in `node:sqlite` by default, or **PostgreSQL** with row-level security per tenant. **zod** validates every boundary: Twilio messages, model output, config and content files. Transcripts are encrypted at rest.
- **AWS**: one EC2 server running the app and Caddy (automatic HTTPS) in Docker, deployed by **GitHub Actions** through a CloudFormation stack, with a reviewer approval on every deploy and no stored AWS keys (OIDC).
- **Kiro** spec-driven development: requirements, design and tasks in `.kiro/specs/`, steering rules for governance, and hooks for secret scanning. Each build phase ended with a gate (type check, lint, tests, build, audit, secret scan) and a written report.

## New during the submission period

The repository was created on December 29, 2026, inside the submission period (December 1, 2026 to January 25, 2027). All code, content and documents were written during the period.

## Challenges

- Keeping the model honest. Hidden facts are never in the prompt until the engine authorizes them. Every reply is checked again for leaked facts, links, phone numbers and repeats before it is spoken.
- Two characters on one call without them talking over each other. The first Relay session never speaks again after its bridge line, and a timeout ends a handoff that never completes.
- Response time. The full reply is validated before any of it is spoken, so the caller waits for the whole model answer (median 2.9 s for the model alone in our check). [UPDATE if sentence-by-sentence streaming is built, with measured numbers.]
- Privacy by default: consent before any transcript, redaction before storage, encryption at rest, configurable retention, pseudonymous trainees and deletion.

## Accomplishments

- 600 automated tests run with no network calls (595 by default, plus 5 row-level security tests against PostgreSQL in Docker). They cover a full scripted call through every layer, role-based access with a denial test for every role, tenant isolation, and scoring determinism checked in a separate process.
- Every log line carries a correlation ID, and no log line contains caller speech or phone numbers.
- [UPDATE AFTER LIVE TEST: live call results and measured end-to-end latency.]

## What we learned

[Owner to write.]

## What's next

Single sign-on, SCORM/xAPI export, and SMS or email scorecards. None of these are built; the full comparison with our original brief is in `docs/brief-traceability.md`.

## Testing instructions for judges

[UPDATE AFTER LIVE TEST: confirm every step on the live system before submitting.]

1. Call [UPDATE: number]. Calls are answered until February 16, 2027. Or open https://crisisline.aerobriefs.com/call in Chrome, Edge, Firefox or Safari, enter the judge passcode and press Call; use the on-screen keypad where the call asks for a key. [UPDATE: only if browser calling is set up for judging.]
2. Listen to the training notice, then press 1 to allow a saved text transcript or 2 to decline.
3. [UPDATE: menu keys, if the scenario menu is on.] Negotiate with Mara. Try empathy, open questions, asking how you can verify their claims, and interrupting her. Ask for her boss to meet Dale.
4. Say "stop simulation" to end the call at any time.
5. Open https://crisisline.aerobriefs.com/dashboard and paste the judge token to see your call's transcript, score and feedback.
[UPDATE: the judge token and, if browser calling is built, the page address and judge passcode go only in a field that judges alone can see; see `docs/submission/judge-access.md`.]

## Safety

CrisisLine is a training simulation, not an emergency, crisis or clinical service. All scenarios are fictional. Full statement: `docs/safety-and-limitations.md`.

## Built with

twilio, conversation-relay, openai, typescript, node.js, fastify, sqlite, postgresql, zod, docker, caddy, aws, github-actions, kiro
