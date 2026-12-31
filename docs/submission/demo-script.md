# Demo video script (target 2:45, limit 3:00)

Requirement AC12.3: under three minutes, with a live call in the first 10 to 15 seconds. Verified manually when recorded.

Official video rules (twilio.devpost.com/rules, read 2026-12-30):
- Less than three minutes. Judges do not have to watch past 3:00.
- Must show the project working on the device it was built for: film or screen-record a real phone (or the browser page, if built) on the live call, not only the dashboard.
- Uploaded to **YouTube** and set to public, with the link on the submission form before **January 25, 2027, 5:00 pm PT**.
- No third-party trademarks or copyrighted music without permission. Use no background music, or a track you have the rights to. Keep other companies' logos out of the frame.
- Judging criterion 5 asks whether the video shows a live call end to end and explains what the agent does, who it is for, and how Twilio powers it. The voice-over below covers all three.

**Prerequisites before recording:**
1. OpenAI adapter built and tested (task P3.9). Done 2026-12-30 (decision 0014). Set `DIALOGUE_PROVIDER=openai` on the server; the offline stand-in only speaks fixed holding lines.
2. Server deployed at `https://crisisline.aerobriefs.com` (decision 0015) and a Twilio number pointed at `/voice`. Needs the promo code (requested 2026-12-30).
3. A live call passes end to end (tasks P1.13, P4.5, P8.6).
4. A dashboard user and a trainer in the trainee's cohort exist (`sudo docker exec crisisline-app node dist/admin/cli.js ...` on the server; see `docs/operations/local-setup.md`).
5. Rehearse the trainee lines and keep test calls short: every call minute comes out of the promo credit.

**Opening (decision 0008):** the spoken opening (training notice plus consent question) takes about 30 seconds. The video starts with the call already dialing, shows the notice beginning, then uses a visible, captioned cut to the first exchange. The product itself is unchanged: the notice stays complete and non-interruptible.

| Time | Screen | Audio | Point made |
|---|---|---|---|
| 0:00 to 0:05 | Phone dialing the CrisisLine number; caption "Live call, Twilio Conversation Relay" | Ring, then "Welcome to CrisisLine. This is a training simulation..." | Live call at second 1 |
| 0:05 to 0:08 | Captioned cut: "Notice and consent question shortened. Caller pressed 1." | Key tone | Safety notice and consent exist |
| 0:08 to 0:35 | Phone screen with live captions | Trainee: "Hello, this is the incident lead." Mara replies. Trainee: "It sounds like you're under a lot of pressure." Mara softens slightly | Distinct character; reacts to empathy |
| 0:35 to 0:50 | Same | Trainee starts a question; Mara talks; trainee interrupts. Mara stops mid-line | Natural barge-in |
| 0:50 to 1:15 | Same, caption "Engine decides what Mara may reveal" | Trainee: "How do we know you have our data?" Mara discloses the data scope only now | Hidden facts gated by the engine, not the model |
| 1:15 to 1:40 | Caption "Handoff via Conversation Relay end + Connect action" | Trainee: "Can I speak to your boss?" Mara: "You want the boss? Fine..." Dale: "Dale here..." | Multi-character handoff with context carried over and a distinct voice for Dale (scenario 1.1.0) |
| 1:40 to 1:50 | Same | Trainee: "Stop the simulation." Goodbye message | Stop phrase |
| 1:50 to 2:30 | Dashboard, SIMULATION banner visible: session view, then score and feedback | Voice-over: "Every call is scored by fixed rules, and every score item points to the transcript turns behind it." | Deterministic, explainable scoring |
| 2:30 to 2:45 | Cohort report, then the architecture diagram from `docs/architecture.md` | Voice-over: "Consent before any transcript, redaction, retention, role-based access. A training tool, not a crisis line." | Enterprise and safety design |

Lines for the trainee are a guide; Mara's and Dale's replies come from the model and will differ. Do not script or edit the characters' lines to look better than the live call.
