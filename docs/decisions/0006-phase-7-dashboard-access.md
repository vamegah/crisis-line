# 0006 Phase 7 dashboard sign-in, cohorts, scenario versioning, admin scope

Date: 2026-12-29
Approver: project owner (Victor Amega), "go with the recommendations"

## Decisions

| Topic | Decision | Rejected |
|---|---|---|
| Sign-in | Per-user random bearer tokens issued by a CLI; SHA-256 hash stored; 30-day default expiry; revocable | Passwords with session cookies and CSRF protection; one shared token per role |
| Trainee link | CLI derives the caller key from a phone number (same HMAC as calls) and links the user; number not stored | DTMF PIN enrollment |
| Cohorts | Explicit cohorts; trainers see trainees in their cohorts; unlinked calls are admin-only | Cohort = whole tenant |
| Scenario versioning | Files in git plus `content.lock.json`; startup fails on in-place edits of published versions; authors list and validate drafts | Draft upload and publish through the API with database storage |
| Admin scope | Users, tokens, cohorts and publishing via CLI only; API offers trainee deletion and the audit log | Admin UI (EXT per Q3) |

## Consequences

- AC9.1 requires trainers to list scenarios, so trainers get `scenarios.list` (titles only). Full definitions with hidden facts stay with Scenario Authors and Tenant Admins.
- The token lookup is the one store query not scoped by tenant, because the token establishes the tenant.
- Persona sheets are locked with their scenario version.
