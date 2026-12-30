# 0011 Tenants, per-tenant settings and number mapping

Date: 2026-12-30
Approver: project owner (Victor Amega). Confirmed the four choices of the G10 plan (decision 0009, Q17).

## Context

Until G10, every call belonged to `DEFAULT_TENANT_ID` and retention, call limits, the auto-enroll cohort and the scenario menu came from the environment. The dashboard was already multi-tenant: the tenant comes from the bearer token.

## Decision

1. **Tenant of a call.** The voice webhook maps Twilio's signed `To` parameter to a tenant through the `phone_numbers` table. Unmapped numbers, and numbers that are not E.164, use `DEFAULT_TENANT_ID` (Q17). Every later step (PIN and menu callbacks, `/voice/action`, the Relay WebSocket `setup` message) finds the tenant from the call's session by CallSid. A call keeps its tenant even if the number is re-mapped mid-call. Rejected: sending the tenant as a TwiML `<Parameter>` and reading it back from the WebSocket, because that takes a tenant id from a message.
2. **Lookups without a tenant filter.** `findTenantForNumber` and `findTenantForCall` are the only new store reads not scoped by tenant, the same documented exception as `findTokenByHash`. They run only behind a validated Twilio signature (webhooks) or a validated WebSocket upgrade. A WebSocket `setup` for an unknown CallSid closes the socket (code 1008) and creates nothing; previously such a setup registered a new session.
3. **Settings fall back to the environment.** A `tenants` row holds optional settings: retention days (transcripts, audit, scores), concurrent call limits (per tenant, per caller), auto-enroll cohort, scenario menu. Unset settings use the environment value. The default tenant needs no row, so a deployment without rows behaves as before. `AUTO_ENROLL_COHORT_ID` names a cohort of the default tenant, so only the default tenant inherits it.
4. **Scenario menu per tenant.** A tenant menu lists `id@version` entries; the CLI checks they are published. At call time an entry that is no longer published is skipped with a warning, so one bad row cannot stop the server. When a tenant row has its own menu, new assignments must use a scenario from it. Without one, any published version can be assigned, as before.
5. **Editing stays in the CLI** (decision 0006): `create-tenant`, `set-tenant`, `map-number`, `unmap-number`, `list-tenants`, plus `--tenant` on every command. Each change writes an audit entry in the target tenant. Audit entries show only the last 4 digits of a number. Tenant Admins can read their own tenant's settings and numbers with `GET /api/tenant`.
6. **Per tenant in memory.** Call slots and PIN failures are counted per tenant (and caller) in this process. `/api/metrics` shows active calls of the caller's tenant.
7. **Retention.** The scheduled purge runs for the default tenant and every tenant row, each with its own days, and writes one `retention.purge` audit entry per tenant. One tenant's failure is logged and does not stop the others.

## Not built

- Separate Twilio accounts or auth tokens per tenant: all tenants share one account.
- Per-tenant API keys: dashboard tokens are already per user and per tenant.
- Database row-level security: SQLite has none; isolation stays in application queries (possible with PostgreSQL, G12).
- Editing settings in the dashboard.

## Consequences

- Phone numbers of the organization are stored in plain text in `phone_numbers`; they are not personal data. They appear in full only in CLI output and `GET /api/tenant` for that tenant's admins.
- Trainees are per tenant: the same caller is a different trainee in each tenant.
- UNVERIFIED until a live call: that Twilio sends `To` in E.164 for every inbound call (its docs say "if possible"). A non-E.164 `To` goes to the default tenant.
