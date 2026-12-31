# Integration Evidence

Rule: record only what was read from an official source. Anything else stays UNVERIFIED.

## Twilio Conversation Relay

Accessed: 2026-12-29. SDK/API version: not applicable yet (no SDK installed).

| Source | URL | Page `dateModified` |
|---|---|---|
| WebSocket messages | https://www.twilio.com/docs/voice/conversationrelay/websocket-messages | 2026-11-18 |
| `<ConversationRelay>` TwiML | https://www.twilio.com/docs/voice/twiml/connect/conversationrelay | not recorded |
| Onboarding | https://www.twilio.com/docs/voice/conversationrelay/onboarding | 2026-09-25 |
| OpenAI starter (README only) | https://github.com/robinske/cr-demo/tree/feature/step4-tool-calling | n/a |

### TwiML

```xml
<Response>
  <Connect action="https://myhttpserver.com/connect_action">
    <ConversationRelay url="wss://mywebsocketserver.com/websocket" welcomeGreeting="Hi! Ask me anything!" />
  </Connect>
</Response>
```

Attributes listed on the TwiML reference page: `url`, `welcomeGreeting`, `welcomeGreetingInterruptible`, `language`, `ttsLanguage`, `ttsProvider`, `voice`, `transcriptionLanguage`, `transcriptionProvider`, `speechModel`, `eotThreshold`, `turnMinSilence`, `turnDetection`, `includeInPrompt`, `partialPrompts`, `partialPromptOnHangup`, `interruptible`, `interruptSensitivity`, `speechTimeout`, `dtmfDetection`, `reportInputDuringAgentSpeech`, `ignoreBackchannel`, `echoPromptFiltering`, `preemptible`, `hints`, `events`, `intelligenceService`, `conversationConfiguration`, `conversationId`, `profanityFilter`, `applicationReconnect`, `debug`. Value ranges and defaults are UNVERIFIED until Phase 1 reads each.

`ttsProvider` choices: `Google`, `Amazon`, `ElevenLabs`. Voice names: UNVERIFIED.

### Messages from Twilio

`setup` (fields include `sessionId`, `callSid`, `from`, `to`, `direction`, `customParameters`; with `applicationReconnect="true"` also `connectionType` and `reconnectAttempt`), `prompt` (`voicePrompt`, `lang`, `last`), `dtmf` (`digit`), `interrupt` (`utteranceUntilInterrupt`, `durationUntilInterruptMs`), `info`, `error`.

### Messages to Twilio

- `text`: `token`, `last`, optional `lang`, `interruptible`, `preemptible`. Docs say do not trim tokens and stream them as available.
- `play`, `sendDigits`, `language`, `config`, `hints`.
- `end` with optional string `handoffData`, returned in the `<Connect action>` callback.

### Authentication

Twilio sends `X-Twilio-Signature` on the WebSocket handshake. Validate with the auth token and request URL, and accept only valid signatures. The exact URL string used for the computation (scheme, host, port behind a tunnel) is UNVERIFIED and must be tested in Phase 1.

### Errors and limits

- Unknown or invalid outbound fields return error 64107 and do not end the session. Ten consecutive malformed messages close the socket with code 1007.
- Without `applicationReconnect="true"`, a dropped WebSocket fails the call. With it, Twilio buffers up to 500 inbound events or 10 seconds of history and reconnects with a new `setup` message.
- Error 64109 (concurrency limit) and 64104 (max call duration) end the session. The numeric limits are UNVERIFIED.

### Account prerequisite

Accept the predictive and generative AI/ML addendum in Console (Voice, Settings, Privacy and Security). Create a TwiML App whose Voice URL returns the TwiML above.

### Attribute values used in Phase 1 (from the TwiML reference, accessed 2026-12-29)

- `welcomeGreetingInterruptible` and `interruptible`: `none`, `dtmf`, `speech`, `any`.
- `interruptSensitivity`: `high`, `medium`, `low`.
- `turnMinSilence`: integer 100 to 2000 ms, applies only when `turnDetection` is `true`. Docs advise `speechTimeout` at least 300 ms above it (not yet configurable).
- `applicationReconnect`: `true` keeps the call up and reconnects with a `setup` whose `connectionType` is `reconnect`.
- `<Parameter name value>` children of `<ConversationRelay>` arrive in `setup.customParameters`. Docs warn not to put PCI data in them. CrisisLine sends only a random correlation ID.

### SDK used for signature validation

`twilio` npm package 6.4.1 (`lib/webhooks/webhooks.d.ts`): `validateRequest(authToken, twilioHeader, url, params, algorithm?)` and `getExpectedTwilioSignature(authToken, url, params, algorithm?)`. Default algorithm is HMAC_SHA1 with the auth token. HMAC_SHA256 with a shared key also exists. CrisisLine uses the default.

### `<Connect action>` callback (used for character handoff, Phase 4)

From the `<ConversationRelay>` TwiML reference, "Result of TwiML execution" (accessed 2026-12-29). When `<Connect>` ends, Twilio requests the `action` URL with call and session details. Documented example fields: `AccountSid`, `CallSid`, `CallStatus`, `From`, `To`, `Direction`, `ApplicationSid`, `SessionId`, `SessionStatus` (`ended` when the app sent `end`, `failed` on error, `completed` when the caller hung up), `SessionDuration`, `HandoffData` (the string sent in the `end` message), and on failure `ErrorCode` and `ErrorMessage`.

UNVERIFIED: the HTTP method (the examples are shown as JSON; standard TwiML callbacks are form-encoded POSTs), and that the callback carries `X-Twilio-Signature`. CrisisLine treats it like the voice webhook (form POST, signature required) until the live test confirms.

### DTMF for consent (Phase 5)

From the `<ConversationRelay>` TwiML reference, attribute table (accessed 2026-12-29): `dtmfDetection` "Specifies whether the system sends Dual-tone multi-frequency (DTMF) keypresses over the WebSocket. Set to `true` to turn on DTMF events." The resulting message is `{"type":"dtmf","digit":"1"}` (Messages from Twilio, above). CrisisLine always sets `dtmfDetection="true"` so the caller can press 1 or 2 to answer the consent question.

UNVERIFIED until a live call: whether a key pressed while the non-interruptible welcome greeting is still playing is delivered or dropped. If it is dropped, the caller can press again or answer by voice.

### `<Gather>` (phone menu and PIN, gaps G6 and G13; used since decision 0010)

From https://www.twilio.com/docs/voice/twiml/gather (accessed 2026-12-30): attributes `action` (URL; Twilio requests it when input was received and continues with the returned TwiML), `method` (default `POST`), `input` (`dtmf`, `speech`, `dtmf speech`; default `dtmf`), `numDigits`, `finishOnKey` (default `#`), `timeout` (seconds, default 5; starts after nested verbs finish), `actionOnEmptyResult` (default `false`). The action request carries the standard call parameters plus `Digits` for key presses (`SpeechResult` and `Confidence` for speech). Nested verbs allowed: `<Say>`, `<Play>`, `<Pause>`. With no input and `actionOnEmptyResult=false`, the document continues after `<Gather>`. UNVERIFIED until a live call: that the action request carries `X-Twilio-Signature` like other TwiML requests.

Rechecked 2026-12-30 for G6/G13:
- https://www.twilio.com/docs/voice/twiml/gather: `actionOnEmptyResult="true"` "requires `<Gather>` to send a webhook ... regardless of whether input is received"; with `finishOnKey="#"`, Twilio "submits `Digits=1234`" and "the request doesn't include the `#`".
- https://www.twilio.com/docs/voice/twiml: "The interpreter starts at the top of your TwiML document and executes instructions (verbs) in order from top to bottom", so a `<Say>` before `<Gather>` plays fully first. A verb's `action` passes control to the returned document.
- https://www.twilio.com/docs/usage/webhooks/webhooks-security: Twilio signs webhook requests with `X-Twilio-Signature` over the URL and all request parameters; its example parameter set includes `Digits`. This is documentation, not yet observed on a live `<Gather>` action.

Used as: `<Say>notice</Say><Gather input="dtmf" action="<absolute URL>?attempt=N" method="POST" numDigits="8|1" finishOnKey="#" timeout="6|5" actionOnEmptyResult="true"><Say>prompt</Say></Gather>`. The `attempt` query string is part of the signed URL.

### Voices per character (G8)

From https://www.twilio.com/docs/voice/conversationrelay/voice-configuration (accessed 2026-12-30): set `ttsProvider` (`Google`, `Amazon` or `ElevenLabs`) and `voice` on `<ConversationRelay>`; Google and Amazon voice IDs come from the TTS voices table; ElevenLabs IDs take a model suffix such as `-v4`. From https://www.twilio.com/docs/voice/twiml/say/text-speech (accessed 2026-12-30), the Google en-US list includes `en-US-Neural2-F` (female) and `en-US-Neural2-D` (male), among others (`Neural2-A, C, E, G, H, I, J`, `Chirp3-HD-*`).

Scenario version 1.1.0 uses `Google` with `en-US-Neural2-F` for Mara and `en-US-Neural2-D` for Dale, language `en-US`. UNVERIFIED until a live call: how they sound on the phone, extra cost per provider, and whether the voice set in the handoff TwiML applies cleanly to the second Relay session.

### PostgreSQL store (G12)

- Packages, checked on the npm registry 2026-12-30: `pg` 8.23.1 (published 2026-09-30, engines Node 16 or later), `@types/pg` 8.23.1, `pg-mem` 3.0.14 (published 2026-02-26). `npm audit`: 0 vulnerabilities after install.
- pg-mem describes itself as "an experimental in-memory emulation of a postgres database" with a home-made SQL parser (https://github.com/oguimbal/pg-mem, accessed 2026-12-30). It has no row-level security, so those tests run only against real PostgreSQL. pg-mem duplicate-key errors carry SQLSTATE `23505` in `code`, like `pg`.
- Docker image: `postgres:19-alpine`, pinned to digest `sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8` (Docker Hub API, tag pushed 2026-12-17, accessed 2026-12-30).
- Row-level security uses `ENABLE` and `FORCE ROW LEVEL SECURITY`, `CREATE POLICY ... USING ... WITH CHECK`, and `set_config(name, value, true)` for a transaction-local setting read with `current_setting(name, true)`. Superusers and roles with BYPASSRLS skip policies. These are standard PostgreSQL features; the tests run against the pinned image.

### OpenAI dialogue model (P3.9, decision 0014)

Checked 2026-12-30 on developers.openai.com and the npm registry:
- SDK: `openai` 7.83.0 (npm, published 2026-12-30, engines Node 22 or later, repository github.com/openai/openai-node). Client options used: `apiKey`, `maxRetries`, `timeout`, `logLevel` (`'off'`), `fetch`. `npm audit`: 0 vulnerabilities after install.
- Structured outputs (https://developers.openai.com/api/docs/guides/structured-outputs): Responses API `text: { format: { type: "json_schema", name, strict: true, schema } }`; strict schemas list every property in `required` and set `additionalProperties: false`.
- Responses API reference (https://developers.openai.com/api/reference/resources/responses/methods/create): `instructions`, `input`, `max_output_tokens` (minimum 16, includes reasoning tokens), `reasoning.effort`, `store` ("Defaults to true when omitted. If set to true, response data will be stored for at least 30 days"). The SDK's `ReasoningEffort` type allows `none`.
- Models (https://developers.openai.com/api/docs/models): `gpt-6.1-terra` ($1 input, $5 output per 1M tokens; `reasoning.effort` none to max; structured outputs supported); `gpt-6-luna` ($0.10 and $0.50); `gpt-6.3-astra` ($8 and $40, flagship reasoning model).
- Data (https://developers.openai.com/api/docs/guides/your-data): API data is not used for training; abuse-monitoring logs are kept up to 30 days by default; Zero Data Retention needs OpenAI's approval.
- Exact request: `POST https://api.openai.com/v1/responses` with `{ model, instructions, input: [{ role, content }], text: { format: { type: "json_schema", name: "npc_turn", strict: true, schema } }, reasoning: { effort }, max_output_tokens: 400, store: false }`, checked by tests with a fake fetch.

Live check, 2026-12-30, approved by the owner (`npm run admin -- check-openai`, one fictional turn from `harbor-freight-ransomware@1.1.0`): `ok: true`; model `gpt-6.1-terra`, reasoning `none`; 3,666 ms; 1,166 input and 137 output tokens (about $0.0019 at the listed prices); reply passed `validateModelTurn` with 182 characters of speech, signals `acknowledged-emotion`, `open-question`, `calibrated-question`, 0 rejected observations, and disclosures of the three known facts only.

Model comparison, 2026-12-30, approved by the owner: 5 runs each of the same check, run one after another (15 requests, about $0.09 in total). Every reply passed the validator.

| Model | Reasoning | Median | Slowest | Output tokens | Cost per turn (listed prices) | Signals found (of 3 present) |
|---|---|---|---|---|---|---|
| `gpt-6.1-terra` | none | 2,928 ms | 3,293 ms | 117–134 | about $0.0018 | 3 in 5 of 5 runs |
| `gpt-6-luna` | none | 1,407 ms | 2,725 ms | 101–110 | about $0.0002 | 2 in every run (missed open or calibrated question) |
| `gpt-6.3-astra` | low | 3,359 ms | 3,620 ms | 140–144 | about $0.015 | 3 in 5 of 5 runs |

Input was 1,166 tokens in every run. The check does not print the reply, so this measures speed, format and signal detection, not how good the character sounds.

Still UNVERIFIED: response time and character quality over a whole call with growing history, and behavior on a live phone call.

### CI/CD and AWS hosting (decision 0015)
Accessed 2026-12-30. Nothing has been run against AWS yet; the templates and workflows are checked only by linters and a local image build.
| Item | Source | Value used |
|---|---|---|
| `actions/checkout` | GitHub releases and tag API | v7.0.1, `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node` | GitHub releases and tag API | v7.2.0, `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` |
| `aws-actions/configure-aws-credentials` | GitHub releases and tag API | v6.3.3, `789683517d297d8e6dae7a179e3ab5483a61a739`; inputs `role-to-assume`, `role-session-name`, `aws-region` |
| `aws-actions/amazon-ecr-login` | GitHub releases and tag API | v2.2.1, `4e2d8e39d7a39068ab482ed3757ebcfbe06f5e47` |
| `docker/setup-buildx-action` | GitHub releases and tag API | v4.4.1, `f87e5991a6d7451dcb8d9637bfbc97413f497069` |
| `docker/build-push-action` | GitHub releases and tag API | v7.4.0, `c3c9e263c25d99ce0380d002d59b67737d91b0dc` |
| `node:26-alpine` | Docker Hub | `sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33` |
| `caddy:2.11.9-alpine` | Docker Hub | `sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0` |
| `postgres:19-alpine` | Docker Hub | `sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8` |
| `rhysd/actionlint:1.7.12` | Docker Hub (pulled 2026-12-30) | `sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667` |
| cfn-lint | PyPI | 1.64.0 |
| OIDC subject | `GET /repos/vamegah/crisis-line/actions/oidc/customization/sub` | immutable format, prefix `repo:vamegah@102638632/crisis-line@1516855208` |
| AL2023 AMI | docs.aws.amazon.com/linux/al2023/ug/ec2.html | SSM parameter `/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64` |
| ECR `EmptyOnDelete` | CloudFormation `AWS::ECR::Repository` reference | deletes images when the stack deletes the repository |
| Public IPv4 price | aws.amazon.com/blogs/aws/new-aws-public-ipv4-address-charge-public-ip-insights/ | $0.005 per address per hour, attached or not |

UNVERIFIED: the `t3.small` ($0.0208/h) and gp3 ($0.08/GB-month) prices come from third-party price lists, not the AWS pricing page. That Amazon Linux 2023 images include the AWS CLI, SSM Agent and cloud-init is assumed, not checked against AWS documentation this session; the first deploy will show it. The bootstrap role's permissions are written from the CloudFormation resources used; a missing permission would show up as a failed first deploy.

### Streaming replies (decision 0016)
Accessed 2026-12-30. Built and tested offline only; no streamed request has been sent to OpenAI and no streamed call made.
| Item | Source | Contract used |
|---|---|---|
| Relay text tokens | twilio.com/docs/voice/conversationrelay/websocket-messages, "Text tokens message" | `{ type: 'text', token, last }`; `last: false` while more follows, `last: true` ends the reply; Twilio recommends streaming tokens as soon as available; tokens are not trimmed, so spaces are sent explicitly |
| Key order | developers.openai.com/api/docs/guides/structured-outputs, "Key ordering" | Strict structured outputs emit keys in schema order (Responses API) |
| Stream completion | Same guide, streaming example | Text deltas and `response.output_text.done` do not guarantee completion; check for the completed response |
| Stream events | SDK `openai` 7.83.0 types (`ResponseStreamEvent`) | `response.output_text.delta` (`delta`), `response.refusal.delta`, `response.completed` (`response.usage`), `response.failed`, `response.incomplete` (`response.incomplete_details.reason`), `error`. The SDK itself throws on an `error` event |
| Interruptions | Twilio blog "Add Token Streaming and Interruption Handling to a Twilio Voice OpenAI Integration" | Relay pauses TTS on caller speech and reports `utteranceUntilInterrupt`; the app keeps its own history |

Live check, 2026-12-30, approved by the owner (`npm run admin -- check-openai --stream`, 5 runs of the same fictional turn, `gpt-6.1-terra`, reasoning `none`, about $0.009 in total). Every run passed the field check, every sentence check and the whole-reply check; disclosures were the three known facts only.
| Run | First sentence | Whole reply | Sentences | Output tokens | Caller behaviors found (of 3) |
|---|---|---|---|---|---|
| 1 | 2,750 ms | 3,046 ms | 3 | 119 | 2 (missed open question) |
| 2 | 2,373 ms | 2,680 ms | 2 | 139 | 3 |
| 3 | 3,645 ms | 3,985 ms | 3 | 122 | 3 |
| 4 | 1,963 ms | 2,123 ms | 2 | 100 | 2 (missed open question) |
| 5 | 2,128 ms | 2,438 ms | 3 | 119 | 3 |

Median time to the first sentence 2,373 ms; median whole reply 2,680 ms. The first sentence was ready 160 to 340 ms before the end of the same reply. Most of the wait comes before the first token, and the structured fields come before the speech, so streaming saves little with replies of two or three short sentences. With `speech` last, all three behaviors were found in 3 of 5 runs; with `speech` first (decision 0014, earlier the same day) in 5 of 5. Five runs are too few to call this a real difference.

UNVERIFIED: time from the first `text` token to audio on a live call, how one-sentence `text` messages sound, and whether an empty `text` with `last: true` after an interruption has any audible effect.

### Past-call memory (decision 0017)
Live checks, 2026-12-30, approved by the owner (`npm run admin -- check-openai --past-calls`: the standard fictional first turn plus a sample note of two earlier calls, the latest a failure with titles from `rubrics/negotiation-core` 1.1.0; `gpt-6.1-terra`, reasoning `none`; 10 requests, about $0.02 in total). The check never prints the reply; `refersToEarlierCall` is a word match (last time, again, before, earlier, previous, back for more) on the spoken text.
| Batch | Prompt | Replies valid | Referred to an earlier call | All 3 caller behaviors found | Median time | Input tokens |
|---|---|---|---|---|---|---|
| 1 | Note only ("You may refer to them briefly and in character if it fits") | 5 of 5 | 0 of 5 | 3 of 5 | 2,378 ms | 1,277 |
| 2 | Note plus the first-reply rule (`FIRST_REPLY_MEMORY_RULE`) | 5 of 5 | 5 of 5 | 4 of 5 | 2,438 ms | 1,315 |

Every reply disclosed only the three facts known at the start. The first-reply rule is now part of the build. UNVERIFIED: how natural the reference sounds on a phone call (the check does not print replies), and behavior with real stored records instead of the sample note.

### Browser calling (decision 0018)
Accessed 2026-12-30. Built and tested offline only; no token has been used against Twilio and no browser call made.
| Item | Source | Contract used |
|---|---|---|
| SDK package | npm `@twilio/voice-sdk` 2.19.2 (Apache-2.0); twilio.com/docs/voice/sdks/javascript | `dist/twilio.min.js` (328,849 bytes) sets the global `Twilio.Device`; `new Device(token, options)`, `device.connect()` returns a `Call`, `device.destroy()`; `call.disconnect()`, `call.mute(bool)`, `call.isMuted()`, `call.sendDigits(digits)`; events `accept`, `disconnect`, `cancel`, `error` (checked in the package's `.d.ts` files) |
| How a browser call reaches us | Same page, "TwiML app" | Twilio requests the TwiML App's Voice URL and runs the returned TwiML like a phone call |
| Access Token | twilio.com/docs/iam/access-tokens; `twilio` 6.4.1 `jwt/AccessToken.d.ts` | `AccessToken(accountSid, apiKeySid, apiKeySecret, { identity, ttl })` + `VoiceGrant({ outgoingApplicationSid, incomingAllow })`; at most 24 hours; Voice identities: letters, digits, underscores; deleting the API key revokes its tokens. Offline test: HS256 signature, `iss` = API key SID, `sub` = account SID, `grants.voice.outgoing.application_sid`, no incoming grant |
| Hosts the SDK reaches | twilio.com/docs/voice/sdks/network-connectivity-requirements | Signalling `voice-js.roaming.twilio.com` and `voice-js.{edge}.twilio.com` (TLS 443), Insights `eventgw.twilio.com`, device sounds `sdk.twilio.com`; media over UDP to 168.86.128.0/18 (WebRTC, outside CSP) |
| Codec option | Same page | `codecPreferences: ['opus', 'pcmu']` |
| Console setup | Twilio blog "Add Voice AI to your website with the Twilio Voice JavaScript SDK and ConversationRelay" | Standard API key (secret shown once); TwiML App Request URL pointing at the voice webhook |

UNVERIFIED: the `From` (expected `client:<identity>`), `To` and `callType` values on a real browser call, whether the content security policy covers every host the SDK uses in practice, and the per-minute price of browser calls.

### First AWS deploy (decision 0015, task D2)
2026-12-31, each run approved by the owner in the `production` environment.
| Run | Result | Cause or outcome | Fix |
|---|---|---|---|
| 52995685210 | Failed creating the stack | No reason in the log | PR #28: print FAILED stack events; delete and recreate a stack left in `ROLLBACK_COMPLETE` |
| 53002346227 | Failed | `WebSecurityGroup`: "No default VPC for this user" (the account has no default VPC in us-east-1) | PR #29: the stack creates its own VPC, subnet, internet gateway and routes; the deploy role gets network permissions |
| 53004544102 | Failed | `ec2:CreateVpc` and `ec2:CreateInternetGateway` not allowed: the bootstrap stack had not been updated yet | Owner updated `crisisline-bootstrap` with the new `bootstrap.yml` |
| 53007197512 | Success | Stack created; image built and pushed; settings stored; server online in Systems Manager; app passed `/readyz` on the server; Caddy started. The URL check warned that DNS did not point at the Elastic IP yet | Owner added the A record. It resolved to Cloudflare at first because the record was proxied; switched to DNS only |
| 53011126731 | Success | `https://crisisline.aerobriefs.com/readyz` ready, checked from GitHub's runner (Let's Encrypt certificate obtained by Caddy) | None |

Verified: GitHub OIDC role assumption with the immutable subject, the `production` approval gate, CloudFormation create with the stack's own network, ECR push, SSM Parameter Store settings (8 present on the server), SSM Run Command deploy, Caddy HTTPS. Not yet verified: a deploy that updates a running stack with a template change, and anything involving Twilio calls.

### Destroy (decision 0015, task D3)
2026-12-31, run 53021033286 (`destroy.yml` from `main`, `confirm=crisisline`, `keep_data_snapshot=true`), approved by the owner, who chose to take the stack down while waiting for the Twilio promo code. A waiting Deploy run was cancelled first, because Deploy and Destroy share one concurrency group.
| Step | Result |
|---|---|
| Check confirmation | Passed |
| Find the stack | Found; data volume and instance read from the outputs |
| Stop the app | Run Command `docker stop` finished with status Success |
| Snapshot the data disk | `snap-07eff180b18e21163` started and completed (kept outside the stack) |
| Delete the stack | `stack crisisline deleted` (server, data disk, Elastic IP, VPC and network, ECR repository and images, instance role) |
| Delete the app settings | 5 parameters under `/crisisline/app/` deleted |

Afterwards `https://crisisline.aerobriefs.com/readyz` timed out. The bootstrap stack and the GitHub environment settings were kept, as designed. Left for the owner: the Cloudflare A record still pointed at the released IP 54.81.126.97 (to be deleted), and the snapshot (to delete or keep). A later deploy gets a new Elastic IP.

### Caveats

- A mid-session voice switch for character handoff is UNVERIFIED (open question Q4).
- The hackathon resources page (text supplied by the owner) and the official rules (twilio.devpost.com/rules) were reviewed 2026-12-30; findings are in `docs/submission/judge-access.md`, `docs/submission/demo-script.md`, `docs/submission/devpost.md` and open questions Q20 to Q25. Also read that day: the OpenAI tutorial part 2 (token streaming and interruptions), the Voice JavaScript SDK page, the Access Tokens page, the browser-calling tutorial, and the Anti-Fraud Developer's Guide. The plans in `docs/implementation/plans/` cite them.
- The starter kits (OpenAI, Anthropic, Gemini), tutorial parts 1 and 3, TAC SDKs and the multilingual sample are NOT REVIEWED. CrisisLine does not use them.
- Pricing and free-tier limits are UNVERIFIED.
