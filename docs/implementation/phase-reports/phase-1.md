# Phase 1 report: Conversation Relay foundation

Date: 2026-12-29
Status: AUTOMATED GATE PASSED. LIVE SMOKE TEST (P1.13) NOT RUN, needs your Twilio account and approval.

## Environment

Windows, PowerShell 5.1, Node v26.15.1, npm 11.21.3. All commands run with `npm.cmd` from the repository root.

## Gate results (actual output, final run after all fixes)

| Check | Command | Result |
|---|---|---|
| Type check | `npm.cmd run typecheck` (`tsc -p tsconfig.json --noEmit`) | exit 0, no errors |
| Lint | `npm.cmd run lint` (`eslint .`, typescript-eslint `strictTypeChecked`) | exit 0, 0 problems |
| Unit and integration tests | `npm.cmd run test` (`vitest run`) | exit 0. 10 files, 78 tests, 78 passed. Duration 15.6 s |
| Build | `npm.cmd run build` (`tsc -p tsconfig.build.json`) | exit 0 |
| Dependency audit | `npm.cmd audit --audit-level=low` | exit 0, "found 0 vulnerabilities" |
| Secret scan | `.kiro/hooks/scan-secrets.ps1` | exit 0, no findings |

Failures found and fixed during the phase (none were fixed by weakening a check):

- Type check: Fastify inferred pino's `Logger` type, so the app was not a plain `FastifyInstance`. Fixed with explicit generics in `src/app.ts`. A zod `coerce` input type mismatch in `src/config/env.ts` was fixed with an explicit string-to-number transform.
- Lint: an unnecessary type argument, a deprecated Fastify option (`disableRequestLogging`, removed), and an `async` handler with no `await` (`/healthz`). All fixed in source.
- Test: one assertion in `tests/unit/config.test.ts` used the wrong regex for a correct error message. The assertion now checks the exact message, which is stricter than before.

Default tests make no network calls. Twilio is simulated by computing real `X-Twilio-Signature` values with a dummy token through the official `twilio` helper.

## Dependencies added (exact pins, checked on the npm registry 2026-12-29)

Runtime: fastify 5.12.10, @fastify/formbody 9.0.2, twilio 6.4.1, zod 4.6.7, ws 8.23.4, pino 10.4.0.
Dev: typescript 6.0.3, vitest 5.1.2, vite 8.4.6 (required peer of vitest), eslint 10.17.0, @eslint/js 10.0.1, typescript-eslint 8.79.0, tsx 4.23.18, @types/node 26.6.12, @types/ws 8.18.2.

TypeScript is 6.0.3, not the newer 7.1.2, because typescript-eslint 8.79.0 declares a peer range of `>=4.8.4 <6.1.0`.

npm blocked the `esbuild` postinstall script (used by `tsx`) under its install-scripts policy. I did not approve it. Tests and build do not use it. `npm run dev` uses tsx and is not yet verified on this machine.

## Acceptance criteria

| AC | Status | Evidence |
|---|---|---|
| AC1.1 Signed `POST /voice` returns `<Connect><ConversationRelay>`; bad or missing signature returns 403 | Met (tested) | `voice-flow.test.ts` webhook tests |
| AC1.2 Unsigned or wrongly signed WebSocket handshake refused before upgrade | Met (tested) | handshake 403 tests |
| AC1.3 `setup` creates exactly one active session with correlation ID; close sets ENDED with reason | Met (tested) | full-call test checks events and seq 1..3 |
| AC1.4 Duplicate webhook or setup creates no second session | Met (tested) | unit and integration duplicate tests |
| AC1.5 `/healthz` 200; `/readyz` 503 when store down | Met (tested). Missing config stops startup instead of serving 503 (by design: fail fast) |
| AC1.6 Outbound messages schema-validated; unknown fields rejected locally | Met (tested) | `messages.test.ts` |
| AC1.7 Reconnect attaches to existing session without a new greeting | Met (tested) for session state. The greeting comes from TwiML, which a reconnect does not refetch. Live behavior unverified |
| AC1.8 Canary secret never in logs | Met (tested) | logger tests and full-flow log test also check caller numbers and speech |
| AC1.9 Voice and turn settings from config, values per docs | Met (tested). No voice is configured by default; Twilio defaults apply |
| AC2.1 First spoken output is the simulation notice | Met in TwiML (tested). Spoken behavior unverified until live call |
| P1.11 Rate limit and body size limit | Met (tested): 429 after limit, 413 over 16 KB |
| P1.13 Live call through a tunnel | NOT RUN. Needs your Twilio account, number and approval |

## Security and privacy findings

- Signatures are checked on the webhook and on the WebSocket handshake. The handshake accepts the configured URL in `wss://` or `https://` form, because Twilio's docs do not say which form is signed. Both still need a valid HMAC from the auth token. The server logs which form matched, so the live test can settle this and narrow the list.
- Logs never contain caller speech (only its length), caller numbers, the auth token, or the signature header. Phone numbers in free text are masked to the last two digits.
- No transcripts are stored (decision Q5). Sessions keep only call metadata.
- Tenant comes from server configuration, never from the request.
- The session store is in memory. A restart loses sessions. SQLite arrives in Phase 2 (P2.7).
- The rate limiter is per process and keyed by client IP. Behind a tunnel, set `TRUST_PROXY=true`, otherwise every caller shares the tunnel's IP.
- `X-Twilio-Signature` validation depends on `PUBLIC_BASE_URL` matching exactly what Twilio calls. A mismatch rejects real calls with 403. This is the main live-test risk.

## Not done in this phase (by plan)

- Duplicate-prompt idempotency and turn keys: P3.6.
- Stop phrase and emergency detection: P2.8. The notice tells callers to say "stop simulation", but Phase 1 does not act on it yet.
- `<Connect action>` handler: P4.4.
- Concurrency caps per caller and tenant: P8.4.
