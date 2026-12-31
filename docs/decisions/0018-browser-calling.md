# 0018 Browser calling with a judge passcode
Date: 2026-12-30
Approver: project owner (Victor Amega). Approved the plan in `docs/implementation/plans/browser-calling.md` (open question Q23, task B1).

## Context
The contest page says browser calls through the Voice JavaScript SDK cost less than phone calls and that judges can use the same page to try a project. The rules accept a website or demo as well as a phone number for testing. The phone number stays the main path.

## Decision
1. **Off unless fully configured.** `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` (secret), `TWILIO_TWIML_APP_SID` and `BROWSER_CALL_PASSCODE` (secret, 12 to 128 characters) must all be set; a partial set fails startup. Otherwise `/call` and `/call/token` do not exist.
2. **Page.** `GET /call` serves `public/call/` and the SDK bundle (`@twilio/voice-sdk` 2.19.2, `dist/twilio.min.js`) from our own origin. No inline scripts. Content security policy: same-origin scripts and styles, `connect-src` to `https://*.twilio.com` and `wss://*.twilio.com`, `media-src https://sdk.twilio.com` (device sounds), from Twilio's "Voice SDKs Network Connectivity Requirements". `Permissions-Policy: microphone=(self)`. The page has a keypad that sends digits with `Call.sendDigits`, for the consent and menu steps.
3. **Token endpoint.** `POST /call/token` with `{ passcode }`:
   - SHA-256 digests compared in constant time;
   - 5 requests per client IP per minute (429);
   - 50 wrong passcodes in an hour, across all clients, pause the endpoint (503) for the rest of that hour. The plan said "until restart"; the hour window needs no operator and still stops guessing;
   - success: a token with a 300-second lifetime, identity `browser_<32 hex random>`, `VoiceGrant({ outgoingApplicationSid: TWILIO_TWIML_APP_SID, incomingAllow: false })`, signed locally with the `twilio` library (`TwilioVoiceTokenSigner`). `cache-control: no-store`;
   - the passcode, token and key secret are never logged; the two secrets are masked like the others.
4. **Tenant.** For a call with `From=client:...` the webhook ignores `To`, because the page chooses it, and uses `BROWSER_TENANT_ID` (default `DEFAULT_TENANT_ID`). This holds even when browser calling is off, for any `client:` caller.
5. **Caller key.** `callerKey` now also accepts `client:browser_<32 hex>` and hashes `browser:<identity>` with `TRAINEE_KEY_SECRET`, a different input from phone numbers. Each visit is a separate pseudonymous trainee and the per-caller limit applies per visit. Other `client:` and `sip:` callers still get no key.
6. **Everything else is the phone path.** Signature check on `/voice` (the TwiML App's Voice URL), notice, consent, menu, scenario, per-tenant call limit, 20-minute cap.
7. **Revoking.** Delete the API key in Console (revokes every token made with it), or unset the passcode and deploy.

## Alternatives rejected
- **Loading the SDK from a CDN.** A third-party script host; the npm package already ships the bundle.
- **No passcode.** Anyone could spend call minutes.
- **Taking the tenant from a page parameter.** Against the tenant rule: the server decides the tenant.

## Consequences
- New runtime dependency `@twilio/voice-sdk` 2.19.2 (Apache-2.0, 329 KB browser file); `npm audit` 0 vulnerabilities.
- Owner setup in Twilio Console: a Standard API key and a TwiML App with Voice URL `https://crisisline.aerobriefs.com/voice` (POST). Needs the upgraded account.
- UNVERIFIED until a live browser call: the `From`, `To` and `callType` values Twilio sends, whether the policy allows every host the SDK uses, and the per-minute price of browser calls.
- Browser visits get no past-call memory (decision 0017), because every visit is a new trainee.
