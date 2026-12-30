import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ContentDirs } from '../scenarios/content-lock.js';
import type { Store, TenantContext } from '../store/types.js';
import { checkDraft, DraftContentSchema, type DraftCheckContext } from './draft.js';

/**
 * G11 CLI export (decision 0012). Writes a valid draft as content files for the operator to
 * publish and commit. Refuses drafts with problems and never overwrites a file. If a write
 * fails, files written by this export are removed again.
 */
export type ExportResult = { ok: true; files: string[]; scenario: string; rubric: string | undefined } | { ok: false; issues: string[] };

const asRecord = (v: unknown): Record<string, unknown> => v as Record<string, unknown>;

export async function exportDraft(
  store: Store,
  ctx: TenantContext,
  draftId: string,
  check: DraftCheckContext,
  dirs: ContentDirs,
  now: Date,
): Promise<ExportResult> {
  const draft = await store.getDraft(ctx, draftId);
  if (!draft) return { ok: false, issues: ['unknown draft in this tenant'] };
  const content = DraftContentSchema.parse(JSON.parse(draft.content));
  const result = checkDraft(content, check);
  if (!result.valid || !result.scenario) return { ok: false, issues: result.issues };
  const { id, version } = result.scenario;

  const planned: [string, unknown][] = [[join(dirs.scenarios, id, `${version}.json`), content.scenario]];
  for (const p of content.personas) planned.push([join(dirs.characters, `${String(asRecord(p).id)}@${version}.json`), p]);
  let rubricKey: string | undefined;
  if (content.rubric !== undefined) {
    const r = asRecord(content.rubric);
    rubricKey = `${String(r.id)}@${String(r.version)}`;
    planned.push([join(dirs.rubrics, String(r.id), `${String(r.version)}.json`), content.rubric]);
  }
  const existing = planned.filter(([path]) => existsSync(path)).map(([path]) => `${path} already exists; nothing was written`);
  if (existing.length > 0) return { ok: false, issues: existing };

  const written: string[] = [];
  try {
    for (const [path, value] of planned) {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
      written.push(path);
    }
  } catch (err) {
    for (const path of written) rmSync(path, { force: true });
    throw err;
  }
  await store.markDraftExported(ctx, draftId, now.toISOString());
  await store.appendAudit(ctx, {
    actor: 'cli',
    action: 'draft.exported',
    target: `draft:${draftId}`,
    details: JSON.stringify({ revision: draft.revision, scenario: `${id}@${version}`, rubric: rubricKey, files: written.length }),
    correlationId: undefined,
    at: now.toISOString(),
  });
  return { ok: true, files: written, scenario: `${id}@${version}`, rubric: rubricKey };
}
