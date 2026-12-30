# Demo video script (target 2:45, limit 3:00)

Requirement AC12.3: under three minutes, with a live call in the first 10 to 15 seconds. Verified manually when recorded.

**Prerequisites before recording (not done yet):**
1. OpenAI adapter built and tested (task P3.9). With the offline stand-in, Mara only speaks fixed holding lines and the scenario does not react.
2. A live call passes end to end (tasks P1.13, P4.5, P8.6).
3. A dashboard user and a trainer in the trainee's cohort exist (`npm run admin -- ...`).

**Opening (decision 0008):** the spoken opening (training notice plus consent question) takes about 30 seconds. The video starts with the call already dialing, shows the notice beginning, then uses a visible, captioned cut to the first exchange. The product itself is unchanged: the notice stays complete and non-interruptible.

| Time | Screen | Audio | Point made |
|---|---|---|---|
| 0:00 to 0:05 | Phone dialing the CrisisLine number; caption "Live call, Twilio Conversation Relay" | Ring, then "Welcome to CrisisLine. This is a training simulation..." | Live call at second 1 |
| 0:05 to 0:08 | Captioned cut: "Notice and consent question shortened. Caller pressed 1." | Key tone | Safety notice and consent exist |
| 0:08 to 0:35 | Phone screen with live captions | Trainee: "Hello, this is the incident lead." Mara replies. Trainee: "It sounds like you're under a lot of pressure." Mara softens slightly | Distinct character; reacts to empathy |
| 0:35 to 0:50 | Same | Trainee starts a question; Mara talks; trainee interrupts. Mara stops mid-line | Natural barge-in |
| 0:50 to 1:15 | Same, caption "Engine decides what Mara may reveal" | Trainee: "How do we know you have our data?" Mara discloses the data scope only now | Hidden facts gated by the engine, not the model |
| 1:15 to 1:40 | Caption "Handoff via Conversation Relay end + Connect action" | Trainee: "Can I speak to your boss?" Mara: "You want the boss? Fine..." Dale: "Dale here..." | Multi-character handoff with context carried over. A distinct voice for Dale needs persona voice settings, which are not set yet |
| 1:40 to 1:50 | Same | Trainee: "Stop the simulation." Goodbye message | Stop phrase |
| 1:50 to 2:30 | Dashboard, SIMULATION banner visible: session view, then score and feedback | Voice-over: "Every call is scored by fixed rules, and every score item points to the transcript turns behind it." | Deterministic, explainable scoring |
| 2:30 to 2:45 | Cohort report, then the architecture diagram from `docs/architecture.md` | Voice-over: "Consent before any transcript, redaction, retention, role-based access. A training tool, not a crisis line." | Enterprise and safety design |

Lines for the trainee are a guide; Mara's and Dale's replies come from the model and will differ. Do not script or edit the characters' lines to look better than the live call.
