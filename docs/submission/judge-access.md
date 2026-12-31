# Judge access (AC12.4, task P9.5)
Status: BLOCKED on the Twilio promo code (requested by the owner 2026-12-30; Twilio sends none from Dec 23 to Jan 4 and allows 3 business days). The OpenAI key exists (decision 0014). Hosting is chosen and the pipeline is merged (decision 0015); the first deploy has not run.

## Dates (official rules, twilio.devpost.com/rules, read 2026-12-30)
| Date | What |
|---|---|
| Jan 22, 2027, 12:00 pm PT | Last day to request the promo code |
| Jan 25, 2027, 5:00 pm PT | Submission deadline. **The promo code also expires.** |
| Feb 4 to Feb 16, 2027, 5:00 pm PT | Judging. The project must stay testable and free of charge until it ends. |
| Feb 19, 2027 | Winners announced |

Owner decision 2026-12-30: keep the AWS stack and the Twilio number up until February 16. Consequences:
- Twilio usage after January 25 (judges' calls) is paid from the owner's own Twilio balance, not the promo code. Keep a positive balance.
- AWS runs about $21 per month (decision 0015), so about $35 from early January to February 16. OpenAI usage is billed by OpenAI.
- Run the Destroy workflow and release the number only after February 16, not after recording the demo.

## Approach: an inbound number judges can dial
The rules accept a phone number or an outbound-call trigger. CrisisLine answers inbound calls. No outbound trigger is built, and none is planned: with no outbound calls, the main toll-fraud route does not exist. Browser calling with a judge passcode is built (decision 0018) and is a second way in: `https://crisisline.aerobriefs.com/call`. It is off until the Twilio API key, TwiML App and passcode are set (`docs/operations/local-setup.md`, Deploy step 7). Give judges the passcode only where judges alone can see it (Q24), and delete the API key after February 16.

Steps once the promo code arrives:
1. Upgrade the Twilio account with the code (Billing > Overview > Add more funds > Redeem promo code). Conversation Relay is not on trial accounts. Accept the Predictive and Generative AI/ML Features Addendum (Voice > Settings).
2. Buy a **local** US number, not toll-free. Twilio's anti-fraud guide names traffic pumping to toll-free numbers as a fraud pattern.
3. Deploy (Actions > Deploy) and point the number's Voice URL to `https://crisisline.aerobriefs.com/voice` (POST).
4. Lock down the account (Twilio Anti-Fraud Developer's Guide, twilio.com/docs/usage/anti-fraud-developer-guide, read 2026-12-30). These are Console settings, not code:
   - turn on two-factor authentication;
   - Voice geographic permissions: turn off outbound calling to every country, since CrisisLine only receives calls;
   - SMS geographic permissions: turn off, since CrisisLine sends no SMS;
   - set a usage trigger on daily spend and on call minutes, so unusual traffic raises an alert;
   - check Billing > Overview during the judging window.
5. Cost and abuse controls already in the code:
   - 1 call per caller and 10 per tenant at a time;
   - a 20-minute call cap;
   - a per-IP webhook rate limit, and Twilio signature checks on every webhook.
   Consider lowering `MAX_CONCURRENT_CALLS_PER_TENANT` and `MAX_CALL_DURATION_MS` for the judging window. The deploy workflow does not set these; add them by hand as String parameters `/crisisline/app/MAX_CONCURRENT_CALLS_PER_TENANT` and `/crisisline/app/MAX_CALL_DURATION_MS` in Systems Manager > Parameter Store, then run Deploy again. The server reads every parameter under `/crisisline/app/`.
6. Run one full live call (P8.6) before publishing the number.
7. Put the number, the judging dates and the testing instructions in the Devpost text (`docs/submission/devpost.md`).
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

## Running these on the AWS server
On the deployed server the admin commands run inside the app container. Open a Session Manager shell (EC2 console > the `crisisline` instance > Connect), then replace `npm run admin --` with `sudo docker exec crisisline-app node dist/admin/cli.js`. `TRAINEE_KEY_SECRET` is a GitHub environment secret and `AUTO_ENROLL_COHORT_ID` a GitHub environment variable; both reach the server on the next Deploy run.

## Keep the judge token out of public text
The judge token shows every consented, redacted transcript in the judges cohort. Put it only in a field that judges alone can see. Whether the Devpost testing instructions field is private is UNVERIFIED; check the form before pasting it, and otherwise give it to the organizers through a private channel. Revoke it after February 16.
