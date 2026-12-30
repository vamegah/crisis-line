# Judge access (AC12.4, task P9.5)

Status: BLOCKED. This needs the owner's Twilio account, a phone number, a deployed public HTTPS host, and the OpenAI key. None exist yet (decision 0002).

## Planned approach: an inbound number judges can dial

CrisisLine already answers inbound calls. No outbound-call trigger is built, and building one would need Twilio REST calls and a key that are not in scope.

Steps once the account is ready:

1. Deploy the server on a public HTTPS host with a persistent disk for the SQLite file. Set `PUBLIC_BASE_URL`, `TWILIO_AUTH_TOKEN`, `TRAINEE_KEY_SECRET`, `TRUST_PROXY` if behind a proxy, and the OpenAI settings once P3.9 exists.
2. Upgrade the Twilio account (Conversation Relay is not on trial accounts) and accept the Predictive and Generative AI/ML Features Addendum.
3. Point the number's Voice URL to `https://<host>/voice` (POST).
4. Cost and abuse controls already in the code:
   - 1 call per caller and 10 per tenant at a time,
   - a 20-minute call cap,
   - a per-IP webhook rate limit.

   Consider also lowering `MAX_CONCURRENT_CALLS_PER_TENANT` and `MAX_CALL_DURATION_MS` for the judging window, and setting a Twilio spend alert.
5. Run one full live call (P8.6) before publishing the number.
6. Put the number, the judging dates and these instructions in the Devpost text: "Call the number, listen to the notice, press 1 or 2, then negotiate. Say 'stop simulation' at any time."

## Live dashboard for judges (decision 0008)

Judges get a **Trainer** token (`npm run admin -- create-user --role trainer --label judges`) and the `/dashboard` URL. A Trainer sees only trainees in their cohorts, so each judge call must be in a "judges" cohort. `TRAINEE_KEY_SECRET` must be set, so every call is linked to a trainee.

Getting judge calls into the cohort: **automatic enrollment** (owner chose option B, decision 0008). With `AUTO_ENROLL_COHORT_ID` set, every caller's trainee joins that cohort on their first call, with an audit entry (`system:auto-enroll`). If the cohort does not exist, the call still works and a warning is logged.

Setup for the judging window:

```
npm run admin -- create-cohort --name Judges              # note the cohort id
npm run admin -- create-user --role trainer --label judges # note the token and user id
npm run admin -- add-to-cohort --cohort <cohortId> --trainer <userId>
# .env: TRAINEE_KEY_SECRET=<32+ characters>, AUTO_ENROLL_COHORT_ID=<cohortId>; restart the server
```

After judging: remove `AUTO_ENROLL_COHORT_ID`, restart, and revoke the token (`npm run admin -- revoke-token --token <tokenId>`).

Consequences: every caller during the window is visible to the judges' token, not only judges. All judges share the token and can see each other's consented, redacted transcripts. Calls without consent show no transcript.
