import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { blankDraft, checkDraft, draftFromPublished, type DraftContent } from '../../src/authoring/draft.js';
import { exportDraft } from '../../src/authoring/export.js';
import { loadPersonaDirectory } from '../../src/characters/persona.js';
import { DEFAULT_CONTENT_DIRS, publishRubric, publishScenario, readLock, verifyContentLock, type ContentDirs } from '../../src/scenarios/content-lock.js';
import { loadScenarioDirectory } from '../../src/scenarios/registry.js';
import { loadRubricDirectory } from '../../src/scoring/rubric.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { makePersonas, makeRegistry, makeRubrics } from '../helpers.js';

/** G11 draft checks and CLI export (decision 0012). */
const ctx = () => ({ registry: makeRegistry(), rubrics: makeRubrics() });
const kestrel = () => {
  const def = makeRegistry().get('kestrel-lane-outage-bridge', '1.0.0');
  if (!def) throw new Error('missing');
  return def;
};
/** A draft with its parts typed as plain objects, so tests can edit fields. */
interface EditableDraft {
  scenario: Record<string, unknown>;
  personas: Record<string, unknown>[];
  rubric?: Record<string, unknown>;
}
const copy = (c: DraftContent): EditableDraft => structuredClone(c) as unknown as EditableDraft;

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('draft checks (G11)', () => {
  it('the starter template passes the checks as it is', () => {
    const r = checkDraft(blankDraft(), ctx());
    expect(r.issues).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.valid).toBe(true);
    expect(r.scenario).toMatchObject({ id: 'new-scenario', version: '1.0.0' });
  });

  it('"start from" copies a published version and updates every version reference', () => {
    const c = copy(draftFromPublished(kestrel(), makePersonas(), makeRubrics(), '1.1.0'));
    expect(c.scenario.version).toBe('1.1.0');
    expect(c.personas.map((p) => [p.id, p.scenarioVersion])).toEqual([
      ['marcus-reed', '1.1.0'],
      ['dana-whitfield', '1.1.0'],
    ]);
    expect(c.rubric).toMatchObject({ id: 'incident-command', version: '1.1.0', scenarios: [{ id: 'kestrel-lane-outage-bridge', version: '1.1.0' }] });
    expect(checkDraft(c, ctx())).toMatchObject({ valid: true, issues: [] });
  });

  it('reports existing versions for the scenario and the rubric', () => {
    const issues = checkDraft(draftFromPublished(kestrel(), makePersonas(), makeRubrics(), '1.0.0'), ctx()).issues.join('\n');
    expect(issues).toMatch(/scenario: version kestrel-lane-outage-bridge@1\.0\.0 already exists/);
    expect(issues).toMatch(/rubric: version incident-command@1\.0\.0 already exists/);
  });

  it('reports persona problems: schema, coverage, duplicates, wrong version, wrong name', () => {
    const base = copy(blankDraft());
    const missing = { ...base, personas: [base.personas[0]] };
    expect(checkDraft(missing, ctx()).issues).toContain('personas: character "second-character" has no persona');
    const dup = { ...base, personas: [...base.personas, base.personas[0]] };
    expect(checkDraft(dup, ctx()).issues).toContain('personas: character "first-character" has 2 personas; keep one');
    const p0 = base.personas[0] ?? {};
    const wrong = { ...base, personas: [{ ...p0, scenarioVersion: '9.9.9' }, base.personas[1]] };
    expect(checkDraft(wrong, ctx()).issues.join()).toMatch(/personas\[0\] \(first-character\): scenarioId and scenarioVersion must be new-scenario and 1\.0\.0/);
    const renamed = { ...base, personas: [{ ...p0, name: 'Someone Else' }, base.personas[1]] };
    expect(checkDraft(renamed, ctx()).issues).toContain('personas[0] (first-character): name does not match the scenario');
    const broken = { ...base, personas: [{ ...p0, fallbackLines: ['only one'] }, base.personas[1]] };
    expect(checkDraft(broken, ctx()).issues.join()).toMatch(/personas\[0\]: fallbackLines: /);
  });

  it('reports scenario problems with paths, and checks the rubric only against a valid scenario', () => {
    const base = copy(draftFromPublished(kestrel(), makePersonas(), makeRubrics(), '1.1.0'));
    const bad = { ...base, scenario: { ...base.scenario, initialStage: 'nowhere' } };
    const issues = checkDraft(bad, ctx()).issues;
    expect(issues).toContain('scenario: initialStage: unknown stage "nowhere"');
    expect(issues).toContain('rubric: fix the scenario first; the rubric is checked against it');
    // A rubric that parses but names only the published 1.0.0 version, not this draft.
    const elsewhere = { ...base, rubric: { ...base.rubric, scenarios: [{ id: 'kestrel-lane-outage-bridge', version: '1.0.0' }] } };
    const r = checkDraft(elsewhere, ctx()).issues.join('\n');
    expect(r).toMatch(/rubric: scenarios must include kestrel-lane-outage-bridge@1\.1\.0/);
  });

  it('warns about web addresses and phone-like numbers without blocking', () => {
    const base = copy(blankDraft());
    const c = { ...base, scenario: { ...base.scenario, summary: 'Call 206 555 0199 or see https://example.org' } };
    const r = checkDraft(c, ctx());
    expect(r.valid).toBe(true);
    expect(r.warnings).toEqual(['scenario.summary: looks like a web address, phone number or real-world claim; scenario content must be fictional']);
  });
});

describe('export-draft (G11)', () => {
  function workspace(): ContentDirs {
    dir = mkdtempSync(join(tmpdir(), 'crisisline-export-'));
    const dirs: ContentDirs = { root: dir, scenarios: join(dir, 'scenarios'), characters: join(dir, 'characters'), rubrics: join(dir, 'rubrics') };
    cpSync(DEFAULT_CONTENT_DIRS.scenarios, dirs.scenarios, { recursive: true });
    cpSync(DEFAULT_CONTENT_DIRS.characters, dirs.characters, { recursive: true });
    cpSync(DEFAULT_CONTENT_DIRS.rubrics, dirs.rubrics, { recursive: true });
    cpSync(join(DEFAULT_CONTENT_DIRS.root, 'content.lock.json'), join(dir, 'content.lock.json'));
    return dirs;
  }
  const T = { tenantId: 'demo-tenant' };
  const NOW = new Date('2026-12-30T12:00:00.000Z');
  async function stored(repo: InMemorySessionRepository, content: DraftContent, id = 'draft-1') {
    await repo.createDraft(T, {
      id,
      scenarioId: 'x',
      scenarioVersion: 'x',
      content: JSON.stringify(content),
      revision: 3,
      status: 'draft',
      createdBy: 'user:a',
      updatedBy: 'user:a',
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      exportedAt: undefined,
    });
  }

  it('writes files that the startup loaders and the content lock accept, then marks the draft exported', async () => {
    const dirs = workspace();
    const repo = new InMemorySessionRepository();
    await stored(repo, draftFromPublished(kestrel(), makePersonas(), makeRubrics(), '1.1.0'));
    const r = await exportDraft(repo, T, 'draft-1', ctx(), dirs, NOW);
    expect(r).toMatchObject({ ok: true, scenario: 'kestrel-lane-outage-bridge@1.1.0', rubric: 'incident-command@1.1.0' });
    expect(existsSync(join(dirs.characters, 'marcus-reed@1.1.0.json'))).toBe(true);
    const registry = loadScenarioDirectory(dirs.scenarios);
    expect(registry.get('kestrel-lane-outage-bridge', '1.1.0')).toBeDefined();
    expect(loadPersonaDirectory(registry, dirs.characters).get('kestrel-lane-outage-bridge', '1.1.0', 'dana-whitfield')?.name).toBe('Dana Whitfield');
    expect(loadRubricDirectory(registry, dirs.rubrics).forScenario('kestrel-lane-outage-bridge', '1.1.0')?.version).toBe('1.1.0');
    const lock = publishRubric(publishScenario(readLock(dirs), 'kestrel-lane-outage-bridge@1.1.0', dirs), 'incident-command@1.1.0', dirs);
    expect(verifyContentLock(lock, dirs)).toEqual([]);
    expect(await repo.getDraft(T, 'draft-1')).toMatchObject({ status: 'exported', exportedAt: NOW.toISOString() });
    const [entry] = (await repo.listAudit(T)).filter((e) => e.action === 'draft.exported');
    expect(JSON.parse(entry?.details ?? '{}')).toEqual({ revision: 3, scenario: 'kestrel-lane-outage-bridge@1.1.0', rubric: 'incident-command@1.1.0', files: 4 });
  });

  it('never overwrites a file and refuses a draft with problems', async () => {
    const dirs = workspace();
    const repo = new InMemorySessionRepository();
    await stored(repo, blankDraft(), 'draft-a');
    expect((await exportDraft(repo, T, 'draft-a', ctx(), dirs, NOW)).ok).toBe(true);
    const before = readFileSync(join(dirs.scenarios, 'new-scenario', '1.0.0.json'), 'utf8');
    await stored(repo, blankDraft(), 'draft-b');
    // The checks only know the server's content, so the second export is caught by the file check.
    const again = await exportDraft(repo, T, 'draft-b', ctx(), dirs, NOW);
    expect(again).toMatchObject({ ok: false });
    expect(JSON.stringify(again)).toMatch(/already exists; nothing was written/);
    expect(readFileSync(join(dirs.scenarios, 'new-scenario', '1.0.0.json'), 'utf8')).toBe(before);

    const broken = copy(blankDraft());
    await stored(repo, { ...broken, personas: [] }, 'draft-c');
    const refused = await exportDraft(repo, T, 'draft-c', ctx(), dirs, NOW);
    expect(refused).toMatchObject({ ok: false });
    expect(JSON.stringify(refused)).toMatch(/has no persona/);
    expect(await exportDraft(repo, { tenantId: 'other' }, 'draft-a', ctx(), dirs, NOW)).toEqual({ ok: false, issues: ['unknown draft in this tenant'] });
  });
});
