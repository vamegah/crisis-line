# 0002 Defer all live Twilio calls to the end

Date: 2026-12-29
Approver: project owner (Victor Amega)

## Context

Live tests need an upgraded Twilio account. The owner is waiting for the $25 hackathon promo credit. Live tasks in the plan: P1.13 (Phase 1 smoke call), P3.9 (real model adapter tests), P4.5 (handoff spike), P8.6 (full live call).

## Decision

All live Twilio calls move to the end of the project, run together before submission. Each CORE phase gate passes on offline checks (fakes only) plus an explicit note of what is still unverified live.

## Consequences

- P1.13 is deferred, and the Phase 1 gate (P1.G) is closed on offline evidence.
- Open live questions stay UNVERIFIED until then: which URL form Twilio signs for the WebSocket handshake, how the training notice and replies sound, reconnect behavior, and the handoff mechanism (Q4).
- Risk: a problem found live arrives late. Mitigation: keep provider details behind adapters, and reserve time before the Jan 25, 2027 deadline. The promo code request window closes Jan 22, 2027, 12:00 pm Pacific.
- The model provider (Q2) can still be tested offline with fakes. A real model key is a separate decision.

## License

`LICENSE` copyright holder set to "Victor Amega" (closes Q10).
