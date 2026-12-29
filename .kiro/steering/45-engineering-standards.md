---
inclusion: always
---
# Engineering standards

Applies once the stack is approved (open question Q1). Current proposal: TypeScript on Node.

- Match existing conventions. Inspect dependencies before adding any. Pin versions and verify them against the registry. Run the dependency audit after every dependency change.
- Strict TypeScript. No `any` without a comment explaining why. Validate all external input (Twilio messages, HTTP bodies, model output, config) with a runtime schema at the boundary.
- Domain modules (`scenarios`, `characters`, `handoffs`, `scoring`, `safety`) do not import adapters or the network. Time and randomness are injected.
- Reducers and scorers are pure functions.
- Every log line and event carries a correlation ID. Logs never contain secrets, tokens or full phone numbers.
- Configuration comes from environment variables validated at startup. `.env.example` holds placeholders only.
- Smallest change that satisfies the task. No unrequested refactors or features.
- Anything not verified against official docs is a labeled stub behind an interface.
- Fictional content only: no real people, companies, incidents or phone numbers in scenarios, fixtures or docs.
