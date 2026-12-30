# 0009 Choices for building gaps G6 to G13

Date: 2026-12-30
Approver: project owner (Victor Amega). The owner approved building all gaps G1 to G13 before the deadline and set the order G9, G8, G7, G6 with G13, G10, G11, G12. The owner did not change any of the recommended options for Q12 to Q18, so they are recorded here as accepted. Each can still be changed before its gap is built.

| Q | Gap | Accepted option |
|---|---|---|
| Q12 | G9 encryption | AES-256-GCM on transcript text and summaries, associated data binds each value to tenant, session and field, key id stored with each value for rotation. `TRANSCRIPT_ENCRYPTION_KEY` (base64 of 32 bytes) is required at startup |
| Q13 | G8 voices | Google voices from Twilio's list (Mara `en-US-Neural2-F`, Dale `en-US-Neural2-D`, other Neural2 voices for new characters), shipped as a new scenario version with versioned persona files |
| Q14 | G7 content | Three fictional scenarios: hostile customer (Renee Holloway, then Gus Ferreira), supplier crisis (Owen Marsh, then legal counsel Helena Cruz), internal incident command (Marcus Reed, then Dana Whitfield). Each with its own rubric |
| Q15 | G6 assignment and menu | Scenario menu by key press during the opening notice when more than one scenario is available; a single open assignment skips the menu; trainers and admins create assignments with a deadline; completion is a finished session with an outcome before the deadline |
| Q16 | G13 PIN | Optional PIN entry after the notice; admin sets PINs with the CLI; scrypt hash stored; PIN takes priority over the caller-number link; 3 failed attempts continue unlinked |
| Q17 | G10 per-tenant | Tenants table with settings; dialed number maps to a tenant; unmapped numbers use `DEFAULT_TENANT_ID` |
| Q18 | G11 authoring UI | Drafts edited and validated in the dashboard and stored in the database; publishing stays a CLI step plus a git commit |

Open: Q19 (G12 PostgreSQL test database). The owner needs to say whether Docker or PostgreSQL is available locally.

## Consequences of G9

- Startup fails without a valid key. Losing the key makes stored transcripts and summaries unreadable; scores, which hold no text, are unaffected.
- Encryption is applied inside `buildApp`, so every way of assembling the app gets it. Database files, backups and copies hold only ciphertext for these two fields.
- Session records, scenario events and audit entries are not encrypted; they hold no speech.
