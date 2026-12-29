# Local setup

Training simulation only. Not an emergency or crisis service.

## Requirements

- Node 24 or later (developed on Node 26). See `.nvmrc`.
- On Windows PowerShell with script execution disabled, use `npm.cmd` instead of `npm`.

## Install and check

```
npm.cmd ci
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run test
npm.cmd run build
```

Default tests use fakes. They make no calls to Twilio or any model provider.

## Configure

Copy `.env.example` to `.env` and fill in `PUBLIC_BASE_URL` and `TWILIO_AUTH_TOKEN`. `.env` is git-ignored. Never commit it.

## Run

```
npm.cmd run build
npm.cmd start
```

Endpoints:

| Path | Purpose |
|---|---|
| `POST /voice` | Twilio voice webhook. Returns `<Connect><ConversationRelay>` TwiML |
| `GET /relay` (WebSocket) | Conversation Relay connection |
| `GET /healthz` | Liveness |
| `GET /readyz` | Readiness (session store reachable) |

## Connect a Twilio number (not yet verified live, task P1.13)

1. Conversation Relay is not available on Twilio trial accounts. Upgrade the account first.
2. In Console, accept the Predictive and Generative AI/ML Features Addendum (Voice > Settings).
3. Expose the server on a public https URL (for example a tunnel) and set `PUBLIC_BASE_URL` to exactly that URL. Set `TRUST_PROXY=true` behind a tunnel.
4. Set the number's (or TwiML App's) Voice URL to `PUBLIC_BASE_URL/voice`, method POST.
5. Call the number. You should hear the training notice, then each thing you say is repeated back.
