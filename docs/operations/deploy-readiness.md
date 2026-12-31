# Deploy and go-live runbook

Reviewed 2026-12-31 against `main` (`f062c6c`). Offline gate on `main`: typecheck, lint, build pass; 690 tests passed, 5 skipped (Docker-only), 695 total; `npm audit` 0 vulnerabilities; secret scan clean. CI passes on GitHub.

The `production` environment already has a required reviewer (`vamegah`) and allows deploys from `main` only. It has no variables or secrets yet, so every push to `main` waits for approval and then stops at "Check required settings" without touching AWS.

## Phase A: AWS, now (does not need the promo code)

**Status 2026-12-31:** Phase A was completed (live with HTTPS), then the stack was destroyed to wait for the promo code. To bring it back: run Deploy, approve it, put the **new** IP from its warning in the Cloudflare A record (DNS only; the old IP is gone, and the old record should be deleted meanwhile), run Deploy again for the certificate, and redo step 6 (the dashboard user was on the deleted data disk). Steps 1 to 3 do not need repeating.

The app needs only the Twilio Auth Token to start (it checks webhook signatures), and the trial account already has one, so the deploy can be tested before the credit arrives. Whether the token stays the same after the upgrade is UNVERIFIED: after step 7, compare it in Console (Account info) and, if it changed, update the `TWILIO_AUTH_TOKEN` secret and deploy again. Cost starts here: about $21 per month (decision 0015), kept until February 16.

1. **Bootstrap.** CloudFormation console, us-east-1: create stack `crisisline-bootstrap` from `deploy/aws/bootstrap.yml` (acknowledge IAM). Copy the `DeployRoleArn` output. Whenever `bootstrap.yml` changes, update this stack (Update > Replace current template) before approving the next deploy. Download the file with GitHub's "Download raw file" button: raw.githubusercontent.com can serve an older cached copy for a few minutes after a merge.
2. **Generate two keys locally** (after `npm.cmd run build`): `npm.cmd run admin -- generate-key` twice. The first is `TRANSCRIPT_ENCRYPTION_KEY`. The second (44 characters) can serve as `TRAINEE_KEY_SECRET`. Keep copies of both: losing the first makes transcripts unreadable; changing the second later breaks the link to earlier trainees (scores, memory).
3. **GitHub `production` environment.**
   - Variables: `AWS_DEPLOY_ROLE_ARN`; `DIALOGUE_PROVIDER=openai`.
   - Secrets: `TWILIO_AUTH_TOKEN` (Console > Account info), `TRANSCRIPT_ENCRYPTION_KEY`, `TRAINEE_KEY_SECRET`, `OPENAI_API_KEY`.
   - Leave `HOSTED_ZONE_ID` empty (DNS is not in Route 53).
4. **First deploy.** Actions > Deploy > Run workflow (from `main`), approve. Expect a warning with the server's IP.
   - The deploy has never run against AWS. If it fails on a missing IAM permission, send the failing step's log; the fix goes into `bootstrap.yml` and the bootstrap stack is updated.
5. **DNS.** At your DNS host, add an A record `crisisline.aerobriefs.com` pointing to that IP. On Cloudflare, set the record to **DNS only** (grey cloud): with the proxy on, the name resolves to Cloudflare, the workflow's check never matches, the certificate request and the per-IP rate limits are affected, and Twilio traffic takes an untested extra hop. Wait until it resolves, then run Deploy again. It must end with "readyz is ready" (Caddy has the certificate).
6. **Dashboard users.** EC2 console > instance `crisisline` > Connect > Session Manager:
   `sudo docker exec crisisline-app node dist/admin/cli.js create-user --role tenant_admin --label admin-1`
   Keep the printed token. Open `https://crisisline.aerobriefs.com/dashboard` and sign in.

## Phase B: Twilio, when the promo code arrives

7. **Upgrade.** Billing > Overview > Add more funds > Redeem promo code. Accept the Predictive and Generative AI/ML Features Addendum (Voice > Settings).
8. **Lock down** (`docs/submission/judge-access.md`): two-factor sign-in; voice geographic permissions off for outbound; SMS geographic permissions off; usage triggers for daily spend and minutes.
9. **Number.** Buy a local US number, not toll-free. Voice URL `https://crisisline.aerobriefs.com/voice`, HTTP POST.
10. **Optional settings, then Deploy again:**
    - `SCENARIO_MENU` (all four scenarios, see `.env.example`), to offer the menu;
    - `PAST_CALL_MEMORY=true` (decision 0017);
    - browser calling (decision 0018): API key, TwiML App, the five settings (`docs/operations/local-setup.md`, Deploy step 7);
    - `DIALOGUE_STREAMING` stays `false` unless test call 5 below shows it helps.

## Phase C: live tests (keep calls short; every minute uses credit)

| Order | Test | Task | Pass when |
|---|---|---|---|
| 1 | One short call: notice, consent (press 1), two turns, "stop simulation" | P1.13 | Signature accepted, Mara answers with the real model, call ends cleanly, transcript and score on the dashboard |
| 2 | Interrupt Mara mid-sentence | P1.13 | She stops; the transcript keeps only what was heard |
| 3 | Ask for "your boss" at the right stage | P4.5 | Dale answers in his own voice; no overlap |
| 4 | Full call through to a scoring outcome | P8.6 | Score items cite turns; cohort report updates |
| 5 | Same call with `DIALOGUE_STREAMING=true` | S1 | Replies start sooner without sounding broken; else keep it off |
| 6 | Second call from the same phone with `PAST_CALL_MEMORY=true` | M1 | Mara refers to the earlier call naturally |
| 7 | Browser call from `/call` | B1 | Connects, keypad works, call lands in the browser tenant |

Record each result in `docs/integration-evidence.md` and mark the task only when it passes.

## Phase D: judging window

11. Judges cohort and trainer token, and `AUTO_ENROLL_COHORT_ID` (`docs/submission/judge-access.md`). The cohort must exist before the variable is set: create it on the server, then set the variable and deploy.
12. Record the demo video (`docs/submission/demo-script.md`), upload it publicly to YouTube, finish the Devpost text (`docs/submission/devpost.md`), and submit before **January 25, 2027, 5:00 pm PT**.
13. Keep the stack and the number up until **February 16, 2027, 5:00 pm PT**. Twilio usage after January 25 is paid from your own balance (the promo code expires).
14. After February 16: revoke the judge token, delete the Twilio API key, run Actions > Destroy (type `crisisline`), release the number.

## Known limits (not blockers)

- Settings that `deploy.yml` does not pass (for example `MAX_CALL_DURATION_MS`, `MAX_CONCURRENT_CALLS_PER_TENANT`, voice tuning) use the app defaults. Override one by adding a String parameter under `/crisisline/app/` in Parameter Store and deploying again.
- One server: a restart or deploy drops calls in progress. Deploy outside test calls.
- Unverified until live: the browser-call values and page policy, streaming audio, and how natural the memory reference sounds (decisions 0016 to 0018).
