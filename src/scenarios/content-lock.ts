import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { canonicalJson, sha256Hex } from '../util/canonical.js';

/**
 * Published content lock (AC9.7, decision 0006). `content.lock.json` records a hash of every
 * published scenario version, its persona files, and every published rubric version.
 * Startup fails if a published file changed or disappeared, so a published version is never
 * edited in place: a change means a new version file, published separately.
 *
 * Hashes are over canonical JSON of the parsed file, so line endings and formatting do not matter.
 */

export const ContentLockSchema = z.strictObject({
  version: z.literal(1),
  scenarios: z.record(z.string(), z.string()),
  personas: z.record(z.string(), z.string()),
  rubrics: z.record(z.string(), z.string()),
});
export type ContentLock = z.infer<typeof ContentLockSchema>;

export interface ContentDirs {
  root: string;
  scenarios: string;
  characters: string;
  rubrics: string;
}

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DEFAULT_CONTENT_DIRS: ContentDirs = {
  root: ROOT,
  scenarios: join(ROOT, 'scenarios'),
  characters: join(ROOT, 'characters'),
  rubrics: join(ROOT, 'rubrics'),
};
export const LOCK_FILE = 'content.lock.json';

const hashFile = (path: string) => sha256Hex(canonicalJson(JSON.parse(readFileSync(path, 'utf8'))));

/** Hashes of all content files currently on disk, keyed like the lock. */
export function currentContent(dirs: ContentDirs = DEFAULT_CONTENT_DIRS): {
  scenarios: Record<string, string>;
  personas: Record<string, { hash: string; scenario: string }>;
  rubrics: Record<string, string>;
} {
  const versioned = (dir: string) => {
    const out: Record<string, string> = {};
    if (!existsSync(dir)) return out;
    for (const id of readdirSync(dir).sort()) {
      const folder = join(dir, id);
      if (!statSync(folder).isDirectory()) continue;
      for (const f of readdirSync(folder).filter((x) => x.endsWith('.json')).sort()) out[`${id}@${f.slice(0, -5)}`] = hashFile(join(folder, f));
    }
    return out;
  };
  const personas: Record<string, { hash: string; scenario: string }> = {};
  if (existsSync(dirs.characters)) {
    for (const f of readdirSync(dirs.characters).filter((x) => x.endsWith('.json')).sort()) {
      const path = join(dirs.characters, f);
      const raw = JSON.parse(readFileSync(path, 'utf8')) as { scenarioId?: unknown; scenarioVersion?: unknown };
      personas[f] = { hash: hashFile(path), scenario: `${String(raw.scenarioId)}@${String(raw.scenarioVersion)}` };
    }
  }
  return { scenarios: versioned(dirs.scenarios), personas, rubrics: versioned(dirs.rubrics) };
}

export function readLock(dirs: ContentDirs = DEFAULT_CONTENT_DIRS): ContentLock {
  const path = join(dirs.root, LOCK_FILE);
  if (!existsSync(path)) return { version: 1, scenarios: {}, personas: {}, rubrics: {} };
  return ContentLockSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function writeLock(lock: ContentLock, dirs: ContentDirs = DEFAULT_CONTENT_DIRS): void {
  const sorted = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)));
  const body = { version: 1, scenarios: sorted(lock.scenarios), personas: sorted(lock.personas), rubrics: sorted(lock.rubrics) };
  writeFileSync(join(dirs.root, LOCK_FILE), `${JSON.stringify(body, null, 2)}\n`, 'utf8');
}

/** Problems with published content. Empty means every published file is unchanged. */
export function verifyContentLock(lock: ContentLock, dirs: ContentDirs = DEFAULT_CONTENT_DIRS): string[] {
  const now = currentContent(dirs);
  const issues: string[] = [];
  const check = (kind: string, key: string, expected: string, actual: string | undefined) => {
    if (actual === undefined) issues.push(`published ${kind} ${key} is missing`);
    else if (actual !== expected) issues.push(`published ${kind} ${key} was changed in place; create a new version instead`);
  };
  for (const [k, h] of Object.entries(lock.scenarios)) check('scenario', k, h, now.scenarios[k]);
  for (const [k, h] of Object.entries(lock.personas)) check('persona', k, h, now.personas[k]?.hash);
  for (const [k, h] of Object.entries(lock.rubrics)) check('rubric', k, h, now.rubrics[k]);
  return issues;
}

/** Adds a scenario version and its persona files to the lock. Refuses to re-publish a changed version. */
export function publishScenario(lock: ContentLock, key: string, dirs: ContentDirs = DEFAULT_CONTENT_DIRS): ContentLock {
  const now = currentContent(dirs);
  const hash = now.scenarios[key];
  if (hash === undefined) throw new Error(`scenario ${key} not found`);
  const existing = lock.scenarios[key];
  if (existing !== undefined && existing !== hash) throw new Error(`scenario ${key} is already published with different content`);
  const personas = { ...lock.personas };
  for (const [file, p] of Object.entries(now.personas)) {
    if (p.scenario !== key) continue;
    if (personas[file] !== undefined && personas[file] !== p.hash) throw new Error(`persona ${file} is already published with different content`);
    personas[file] = p.hash;
  }
  return { ...lock, scenarios: { ...lock.scenarios, [key]: hash }, personas };
}

export function publishRubric(lock: ContentLock, key: string, dirs: ContentDirs = DEFAULT_CONTENT_DIRS): ContentLock {
  const hash = currentContent(dirs).rubrics[key];
  if (hash === undefined) throw new Error(`rubric ${key} not found`);
  const existing = lock.rubrics[key];
  if (existing !== undefined && existing !== hash) throw new Error(`rubric ${key} is already published with different content`);
  return { ...lock, rubrics: { ...lock.rubrics, [key]: hash } };
}
