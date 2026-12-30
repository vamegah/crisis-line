# Devpost submission text (draft)

Sections marked [UPDATE AFTER LIVE TEST] must be filled in from real results before submitting. Do not claim anything here that the live call has not shown.

## Tagline

Rehearse a ransomware negotiation over the phone with AI characters, then get a score that points to exactly what you said.

## Inspiration

Incident response teams read playbooks but rarely practice the conversation itself. Negotiating with an attacker under time pressure is a skill, and skills need rehearsal. CrisisLine turns a phone call into that rehearsal.

## What it does

- A trainee calls a number and hears a training notice. They choose whether a text transcript may be saved; no audio is ever recorded.
- **Mara Voss**, negotiator for a fictional ransomware crew, demands payment for encrypted dispatch servers. The trainee has to lower tension, ask open questions, verify the claims and buy time without promising anything they are not authorized to give.
- A scenario engine tracks hidden state such as trust, tension and disclosed facts. It decides what Mara may reveal. The model never decides what is true.
- Ask for "your boss" at the right moment and the call is handed to **Dale Pruitt**, the crew lead. This uses a Conversation Relay `end` with handoff data and a `<Connect action>` callback. Dale gets what was said aloud, never Mara's private secrets.
- Say "stop simulation" to end. An emergency phrase stops the fiction and points to real help.
- After the call, a rubric scores five behaviors with fixed rules: open questions, acknowledging emotion, verifying before terms, no unauthorized promises, and securing more time. Every score item cites transcript turns.
- Trainers see the transcript, timeline, handoffs, score and feedback in a role-based dashboard, along with a cohort report.

## How we built it

- **Twilio Conversation Relay** for the phone call, speech recognition, text-to-speech, turn-taking and barge-in.
- **TypeScript on Node 26** with Fastify and `ws`. **SQLite** through the built-in `node:sqlite`. **zod** validates every boundary: Twilio messages, model output, config and content files.
- **Kiro** spec-driven development: requirements, design and tasks in `.kiro/specs/`, steering rules for governance, and hooks for secret scanning. Each of the eight build phases ended with a gate (type check, lint, tests, build, audit, secret scan) and a written report.
- Dialogue model: OpenAI [UPDATE AFTER LIVE TEST: model name and how output is structured, once the adapter is built and verified].

## Challenges

- Keeping the model honest. Hidden facts are never in the prompt until the engine authorizes them. Every reply is checked again for leaked facts, links, phone numbers and repeats before it is spoken.
- Two characters on one call without them talking over each other. The first Relay session never speaks again after its bridge line, and a timeout ends a handoff that never completes.
- Privacy by default: consent before any transcript, redaction before storage, 30-day retention, pseudonymous trainees and deletion.

## Accomplishments

- 416 automated tests run with no network calls. They cover a full scripted call through every layer, role-based access with a denial test for every role, and scoring determinism checked in a separate process.
- Every log line carries a correlation ID, and no log line contains caller speech or phone numbers.
- [UPDATE AFTER LIVE TEST: live call results and measured end-to-end latency.]

## What we learned

[Owner to write.]

## What's next

Single sign-on, SCORM/xAPI export, more scenarios (hostile customer, supplier crisis, internal incident command), distinct voices per character, scenario assignment with deadlines, and SMS or email scorecards. None of these are built yet; the full comparison with our original brief is in `docs/brief-traceability.md`. [UPDATE if any gap from G1 to G13 is built before submission.]

## Safety

CrisisLine is a training simulation, not an emergency, crisis or clinical service. All scenarios are fictional. Full statement: `docs/safety-and-limitations.md`.

## Built with

twilio, conversation-relay, typescript, node.js, fastify, sqlite, zod, kiro [UPDATE AFTER LIVE TEST: openai]
