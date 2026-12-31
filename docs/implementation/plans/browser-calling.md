# Plan: browser calling with a judge passcode (Q23)
Status: APPROVED by the owner 2026-12-30; built as decision 0018 (0017 went to past-call memory, built first). One change from this plan: 50 wrong passcodes pause the endpoint for the rest of that hour, not until restart.

## Why
The contest page says browser calls through the Voice JavaScript SDK cost less than phone calls and that judges can use the same page to try a project. The rules accept "a link to a website, functioning demo ... a phone number ... or a way to trigger an outbound call" for testing. The phone number stays the main path; the browser page is a second way in.

## Verified facts this plan depends on
| Fact | Source (read 2026-12-30) |
|---|---|
| `@twilio/voice-sdk` 2.19.2, Apache-2.0, installed from npm; `Device` places calls. The package ships `dist/twilio.min.js` (328,849 bytes), so no bundler is needed. | twilio.com/docs/voice/sdks/javascript; `npm view` and `npm pack --dry-run` |
| A browser call makes Twilio request the TwiML App's Voice URL; the app is named in the Access Token. Twilio then runs the returned TwiML like a phone call. | Same page, "TwiML app" |
| Access Token for Voice: `AccessToken(accountSid, apiKeySid, apiKeySecret, { identity, ttl })` with `VoiceGrant({ outgoingApplicationSid, incomingAllow })`. Maximum lifetime 24 hours. Voice identities may contain only letters, digits and underscores. Deleting the API key revokes every token made with it. | twilio.com/docs/iam/access-tokens |
| The installed `twilio` 6.4.1 package has `jwt.AccessToken` and `VoiceGrant` with `outgoingApplicationSid` and `ttl`. Tokens are signed locally; no Twilio API call. | `node_modules/twilio/lib/jwt/AccessToken.d.ts` |
| Needed in Console: a Standard API key (secret shown once) and a TwiML App whose Voice URL is our `/voice`. | Twilio blog "Add Voice AI to your website with the Twilio Voice JavaScript SDK and ConversationRelay" |
| Supported browsers include current Chrome, Firefox, Edge and Safari; mobile browsers lose the call in the background. | SDK page |

UNVERIFIED: the exact `From` and `To` values on our webhook for a browser call (expected `From=client:<identity>`), the `callType` value in the Relay `setup` message, and the per-minute price of browser calls. The first live browser call confirms the first two; the price is checked on Twilio's pricing page before enabling.

## Design
1. **Off unless fully configured.** The feature is on only when all of these are set: `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` (secret), `TWILIO_TWIML_APP_SID`, `BROWSER_CALL_PASSCODE` (secret, at least 12 characters). Otherwise `/call` returns 404. Startup fails if only some are set.
2. **Page.** `GET /call`: a small page with a passcode field, a Call button, Hang up, mute, and a short notice that this is a training simulation using the microphone. Static files in `public/call/`. The SDK is served from our own server at `/call/twilio.min.js`, copied from the pinned npm package (no third-party script host).
3. **Token endpoint.** `POST /call/token` with `{ passcode }`:
   - constant-time comparison of SHA-256 hashes of the passcode;
   - rate limit per IP (5 per minute), plus a global failure counter: 50 wrong passcodes in an hour turns the endpoint off until restart, with an alert metric;
   - on success, a token with `ttl` 300 seconds, identity `browser_<32 hex random>`, `VoiceGrant({ outgoingApplicationSid: TWILIO_TWIML_APP_SID, incomingAllow: false })`;
   - the passcode and token are never logged; the secret is masked like other secrets.
4. **Webhook: tenant and caller.** For a call whose `From` starts with `client:`:
   - the tenant is `BROWSER_TENANT_ID` (default `DEFAULT_TENANT_ID`). `To` and any other page-chosen parameter are **ignored**, because the browser page decides them. Using them would let a page pick another tenant, against the tenant rule in the governance steering;
   - the caller key: today `callerKey` (`src/privacy/trainee-key.ts`) accepts only E.164 numbers and returns no key for `client:`, `sip:` or anonymous callers, so a browser caller would get no trainee and no score link. Add a second form for our own browser identities only (`client:browser_<32 hex>`): HMAC-SHA256 with `TRAINEE_KEY_SECRET` over `client:<identity>`, a different input prefix from phone keys so the two can never collide. Each browser visit is a separate pseudonymous trainee, and the per-caller limit applies per visit. Other non-phone callers keep getting no key;
   - everything else is unchanged: signature check, the training notice, consent, menu, scenario, per-tenant call limit, the 20-minute cap.
5. **Twilio side (owner, Console).** Create a Standard API key and a TwiML App with Voice URL `https://crisisline.aerobriefs.com/voice` (POST). Add the SIDs as GitHub environment variables and the key secret and passcode as secrets. `deploy.yml` passes them to Parameter Store like the existing settings.
6. **Revoking.** After judging, delete the API key in Console (revokes all tokens) or unset the passcode and deploy.

## Files
| File | Change |
|---|---|
| `package.json`, `package-lock.json` | Add `@twilio/voice-sdk` 2.19.2 (pinned); run the audit. |
| `src/config/env.ts`, `.env.example` | The five settings, all-or-nothing validation, secret masking. |
| `src/adapters/twilio/access-token.ts` (new) | Builds the Voice token with the `twilio` library, behind a small interface so tests can use a fake signer. |
| `src/voice/browser-call.ts` (new) | `/call`, `/call/token`, `/call/twilio.min.js`; passcode check, rate limit, failure counter. |
| `src/voice/webhook.ts` | `client:` callers: tenant from `BROWSER_TENANT_ID`, ignore `To`. |
| `src/privacy/trainee-key.ts` | Key for `client:browser_<hex>` identities, separate prefix from phone keys. |
| `public/call/index.html`, `app.js`, `style.css` (new) | The page. |
| `src/app.ts` | Register the routes when configured. |
| `.github/workflows/deploy.yml`, `docs/operations/local-setup.md` | New variables and secrets; setup steps. |
| Decision 0018, `docs/integration-evidence.md`, `docs/submission/judge-access.md`, `docs/submission/devpost.md` | Record and document. |

No store schema change. No change to scoring or retention.

## Tests (all offline)
- Disabled: `/call` and `/call/token` return 404 when unset; startup fails when only some settings are set.
- Wrong passcode: 401, no token, nothing logged; rate limit returns 429 after 5 tries; the global counter turns the endpoint off.
- Right passcode: the token decodes (verified with the API key secret) to the right account, key, identity pattern, `outgoing.application_sid`, no incoming grant, and a 300-second lifetime.
- Webhook with `From=client:browser_...` and a `To` that maps to another tenant: the call lands in `BROWSER_TENANT_ID`, never the mapped tenant (tenant isolation test).
- Signature check still rejects an unsigned browser-call webhook.
- Per-caller and per-tenant limits apply to browser calls.
- Caller keys: a browser identity gets a key, it differs from any phone key, and other `client:` or `sip:` callers still get none.
- Logs and errors never contain the passcode, token or key secret.
- The page itself has no browser test (like the dashboard); a manual check is part of the live test.

## Live check (needs approval and the upgraded account)
One browser call from Chrome through the deployed server: notice, consent, a few turns, interruption, hang-up, then the dashboard. Records the real `From`, `To` and `callType` values in `docs/integration-evidence.md`.

## Risks
- Anyone with the passcode can spend call minutes. Mitigated by the rate limit, failure counter, short tokens, the existing call limits, usage triggers in Twilio, and revoking the API key after judging.
- The passcode must stay out of public text (Q24).
- A new runtime dependency (the SDK file is served to browsers, not run on the server).

## Size
About 1 to 1.5 days including tests, then the live check.
