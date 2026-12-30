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

## What judges cannot see without a token

The dashboard needs a bearer token. For judging, create a read-only Trainer token whose cohort includes the judges' calls. This only works if `TRAINEE_KEY_SECRET` is set and the judges' numbers are linked, or with a Tenant Admin token, which also allows trainee deletion. Decision needed: whether to show the dashboard live to judges, or only in the video.
