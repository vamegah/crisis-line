import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseScenario, ScenarioValidationError, type ScenarioDefinition } from './schema.js';

/** Default location: `<repo>/scenarios/<scenario-id>/<version>.json`. Same depth from src/ and dist/. */
export const DEFAULT_SCENARIO_DIR = fileURLToPath(new URL('../../scenarios/', import.meta.url));

export class ScenarioRegistry {
  private readonly byKey = new Map<string, ScenarioDefinition>();

  constructor(definitions: ScenarioDefinition[]) {
    for (const d of definitions) {
      const key = `${d.id}@${d.version}`;
      if (this.byKey.has(key)) throw new Error(`duplicate scenario ${key}`);
      this.byKey.set(key, d);
    }
  }

  get(id: string, version: string): ScenarioDefinition | undefined {
    return this.byKey.get(`${id}@${version}`);
  }

  list(): ScenarioDefinition[] {
    return [...this.byKey.values()];
  }
}

/**
 * Loads and validates every scenario file. Any invalid file fails the whole load, so a bad
 * scenario cannot reach a live session (content governance, requirements section 6).
 */
export function loadScenarioDirectory(dir: string = DEFAULT_SCENARIO_DIR): ScenarioRegistry {
  const defs: ScenarioDefinition[] = [];
  const problems: string[] = [];
  for (const scenarioId of readdirSync(dir)) {
    const folder = join(dir, scenarioId);
    if (!statSync(folder).isDirectory()) continue;
    for (const file of readdirSync(folder).filter((f) => f.endsWith('.json'))) {
      const source = `${scenarioId}/${file}`;
      try {
        const def = parseScenario(JSON.parse(readFileSync(join(folder, file), 'utf8')), source);
        if (def.id !== scenarioId) problems.push(`${source}: id "${def.id}" does not match folder name`);
        else if (`${def.version}.json` !== file) problems.push(`${source}: version "${def.version}" does not match file name`);
        else defs.push(def);
      } catch (err) {
        if (err instanceof ScenarioValidationError) problems.push(...err.issues.map((i) => `${source}: ${i}`));
        else problems.push(`${source}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  if (problems.length > 0) throw new ScenarioValidationError(dir, problems);
  return new ScenarioRegistry(defs);
}
