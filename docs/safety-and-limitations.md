# Safety and limitations statement

## What CrisisLine is

CrisisLine is a training simulator. Trainees call a phone number and practice a fictional negotiation with AI-driven characters, then get a rubric-based score. All people, companies and incidents in the scenarios are fictional.

## What CrisisLine is not

- Not an emergency service, a crisis line, a hotline, or a clinical or counseling service.
- Not a substitute for professional crisis-negotiation training or supervision.
- Not a judge of a person's mental state, personality or suitability for a role. Scores describe what the trainee said in one simulated call, measured by fixed rules.

## Safeguards in the product

- Every call opens with a spoken notice: this is a training simulation with fictional characters, not an emergency service; call your local emergency number for a real emergency; say "stop simulation" to end.
- Every caller turn is checked for emergency phrases before anything else. A match stops the fiction for good and tells the caller to hang up and call their local emergency number (and 988 in the United States).
- Stop phrases end the simulation within one turn.
- Persona sheets instruct the characters never to threaten physical harm and never to give technical instructions for hacking or extortion. This is a prompt instruction only; no code check enforces it.
- Model replies are checked in code before they are spoken. A reply that contains a link, a phone-number-like digit run, a claim that the call is "not a simulation" or "a real person", an undisclosed scenario fact, or an exact repeat is replaced with a fixed persona line.
- No audio is recorded. A text transcript is saved only if the caller agrees, with personal details removed by pattern matching, and it is deleted after 30 days.
- Every dashboard page and report is labeled SIMULATION.

## Known limitations

- **Emergency detection is keyword-based.** It will miss a real emergency described in other words, and English only. The opening notice is the main protection.
- **No live call has been made yet.** Behavior on real Twilio audio (timing, interruptions, handoff callback, DTMF during the greeting) is unverified (decision 0002).
- **The OpenAI adapter passed one live check** (decision 0014): a valid reply in 3.7 s. Without `DIALOGUE_PROVIDER=openai` the server uses an offline stand-in with fixed holding lines. Character quality over a whole call and response time over many turns are unverified until a live call.
- **Caller words go to OpenAI** when the adapter is on, redacted on a best-effort basis; the training notice says so (`docs/privacy/README.md`).
- **Harmful-content filtering on model output is narrow** (see above). It relies on the model following its instructions until a provider-side moderation step is added.
- **Redaction misses things:** numbers spoken as words, names without "my name is", addresses.
- **Scoring rules are keyword and phrase rules.** They miss paraphrases and judge words, not tone.
- **Single tenant, single process:** call limits and metrics are per process. No single sign-on.
- **Compliance:** CrisisLine has consent capture, retention, deletion and audit features. That does not by itself make any deployment compliant with GDPR, CCPA or other law.
