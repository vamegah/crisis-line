# 0012 Scenario authoring: dashboard drafts, CLI export

Date: 2026-12-30
Approver: project owner (Victor Amega). Approved the G11 plan with the bundled draft (1) and the persona form, option (b) (2). Follows decision 0009 (Q18).

## Decision

1. **A draft is a bundle**: one scenario, one persona per character, and an optional rubric. These ship together: a new scenario version only loads if every character has a persona, and only scores if a rubric names it.
2. **Editing.** Personas are edited with a form (identity, style, traits, goals, constraints, fixed lines, handoff lines, voice). The scenario definition and the rubric are edited as JSON. Authors start from the starter template or from a published version copied under a new version number, with every version reference updated.
3. **Checks.** Every save runs the startup rules: scenario schema and cross-references, persona schema, one persona per character with matching names and version, the rubric checked against the draft's scenario, and no reuse of a version that already exists in `scenarios/` or `rubrics/`. A draft with problems can still be saved; the problems are listed by path. Web addresses and phone-number-like text produce warnings (the model-output policy patterns), never blocks. This is a backstop for "fictional content only", not a guarantee.
4. **Storage.** Drafts live in the `scenario_drafts` table, per tenant. They are never loaded by calls. Each save must name the revision it started from; an older revision is refused (409), so one author cannot overwrite another's save.
5. **Access.** Scenario Authors and Tenant Admins (`drafts.read`, `drafts.write`). Drafts of another tenant return 404. Bodies are limited to 256 KB. Audit entries (`draft.created`, `draft.updated`, `draft.deleted`, `draft.exported`) hold ids, revisions and counts, never content.
6. **Publishing stays offline.** `npm run admin -- export-draft --tenant <id> --draft <draftId>` re-checks the draft, refuses one with problems, never overwrites a file, and writes `scenarios/<id>/<version>.json`, `characters/<char>@<version>.json` and `rubrics/<rubricId>/<version>.json`. The operator then runs `publish` and commits the files with `content.lock.json`. Git review is the control on new content. Rejected: the dashboard writing content files.

## Consequences

- The persona loader's checks moved into shared functions (`parsePersona`, `personaScenarioIssues`) used by both startup and drafts; its behavior did not change.
- Published content stays global files. Drafts of different tenants may use the same scenario id and version; the export's file check is where that conflict is caught.
- Exported text reaches the dialogue model's prompt once published; review the files before committing.
- The dashboard form has no browser test; the server-side checks are the authority on every save.
