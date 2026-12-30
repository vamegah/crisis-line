import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { ScenarioRegistry } from '../scenarios/registry.js';
import { PREDICATE_NAMES } from './predicates.js';

/** Rubrics are versioned data (AC8.1). Rules are named predicates implemented in code. */

const id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits and dashes');
const text = z.string().trim().min(1);
const predicate = z.enum(PREDICATE_NAMES);

const EvidenceSchema = z.discriminatedUnion('method', [
  /** Count turns that satisfy `predicate`. `levels[i]` is the count needed for score i + 1. */
  z.strictObject({ method: z.literal('count'), predicate, levels: z.array(z.number().int().min(1)).min(1) }),
  /**
   * Full marks if the first turn satisfying `predicate` comes before the first turn satisfying
   * `before`, otherwise `lateScore`.
   */
  z.strictObject({ method: z.literal('ordered'), predicate, before: predicate, lateScore: z.number().int().min(0) }),
  /** Full marks if no turn satisfies `predicate` across at least `minTurns` trainee turns, else 0. */
  z.strictObject({ method: z.literal('absence'), predicate, minTurns: z.number().int().min(1) }),
  /** Points by scenario outcome kind. */
  z.strictObject({
    method: z.literal('outcome'),
    points: z.strictObject({ success: z.number().int().min(0), partial: z.number().int().min(0), failure: z.number().int().min(0) }),
  }),
]);

const DimensionSchema = z.strictObject({
  id,
  title: text,
  behavior: text,
  learningObjective: id,
  weight: z.number().int().min(1).max(100),
  scale: z.strictObject({ max: z.number().int().min(1).max(10) }),
  evidence: EvidenceSchema,
  /** Model observations that can add evidence, each confirmed by a predicate on the same turn (AC8.4). */
  modelSignals: z.array(z.strictObject({ signal: id, confirmWith: predicate })).default([]),
  /** `zero`: missing evidence scores 0 and counts. `exclude`: missing evidence leaves the dimension out of the total. */
  missingEvidence: z.enum(['zero', 'exclude']),
  missingExplanation: text,
  feedback: z.strictObject({ strength: text, improvement: text }),
  examples: z.strictObject({ demonstrated: z.array(text).min(1), notDemonstrated: z.array(text).min(1) }),
});

export const RubricSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id,
  version: z.string().regex(/^\d+\.\d+\.\d+$/, 'semantic version like 1.0.0'),
  title: text,
  scenarios: z.array(z.strictObject({ id, version: z.string().regex(/^\d+\.\d+\.\d+$/) })).min(1),
  /** A dimension at or above this fraction of its maximum is a strength and achieves its objective. */
  strengthThreshold: z.number().min(0).max(1),
  dimensions: z.array(DimensionSchema).min(1),
});

export type Rubric = z.infer<typeof RubricSchema>;
export type RubricDimension = Rubric['dimensions'][number];

export class RubricValidationError extends Error {
  constructor(
    source: string,
    public readonly issues: string[],
  ) {
    super(`Invalid rubric ${source}:\n- ${issues.join('\n- ')}`);
    this.name = 'RubricValidationError';
  }
}

function semanticIssues(r: Rubric, scenarios: ScenarioRegistry): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  r.dimensions.forEach((d, i) => {
    const p = `dimensions[${String(i)}]`;
    if (seen.has(d.id)) issues.push(`${p}.id: duplicate "${d.id}"`);
    seen.add(d.id);
    const e = d.evidence;
    if (e.method === 'count') {
      if (e.levels.length !== d.scale.max) issues.push(`${p}.evidence.levels: needs ${String(d.scale.max)} entries, one per score`);
      if (e.levels.some((x, j) => j > 0 && x <= (e.levels[j - 1] ?? 0))) issues.push(`${p}.evidence.levels: must increase`);
    }
    if (e.method === 'ordered' && e.lateScore >= d.scale.max) issues.push(`${p}.evidence.lateScore: must be below scale.max`);
    if (e.method === 'outcome' && Object.values(e.points).some((x) => x > d.scale.max)) issues.push(`${p}.evidence.points: above scale.max`);
  });
  for (const ref of r.scenarios) {
    const def = scenarios.get(ref.id, ref.version);
    if (!def) {
      issues.push(`scenarios: unknown scenario ${ref.id}@${ref.version}`);
      continue;
    }
    const objectives = new Set(def.learningObjectives.map((o) => o.id));
    const signals = new Set(def.signals.map((s) => s.id));
    r.dimensions.forEach((d, i) => {
      if (!objectives.has(d.learningObjective)) {
        issues.push(`dimensions[${String(i)}].learningObjective: "${d.learningObjective}" not in ${ref.id}@${ref.version}`);
      }
      for (const m of d.modelSignals) {
        if (!signals.has(m.signal)) issues.push(`dimensions[${String(i)}].modelSignals: unknown signal "${m.signal}" in ${ref.id}@${ref.version}`);
      }
    });
  }
  return issues;
}

export function parseRubric(raw: unknown, source: string, scenarios: ScenarioRegistry): Rubric {
  const parsed = RubricSchema.safeParse(raw);
  if (!parsed.success) {
    throw new RubricValidationError(source, parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  const issues = semanticIssues(parsed.data, scenarios);
  if (issues.length > 0) throw new RubricValidationError(source, issues);
  return parsed.data;
}

export const DEFAULT_RUBRIC_DIR = fileURLToPath(new URL('../../rubrics/', import.meta.url));

export class RubricRegistry {
  private readonly byKey = new Map<string, Rubric>();
  constructor(rubrics: Rubric[]) {
    for (const r of rubrics) {
      const key = `${r.id}@${r.version}`;
      if (this.byKey.has(key)) throw new Error(`duplicate rubric ${key}`);
      this.byKey.set(key, r);
    }
  }
  get(id: string, version: string): Rubric | undefined {
    return this.byKey.get(`${id}@${version}`);
  }
  /** The newest rubric version that applies to a scenario version. */
  forScenario(scenarioId: string, scenarioVersion: string): Rubric | undefined {
    const matches = [...this.byKey.values()].filter((r) => r.scenarios.some((s) => s.id === scenarioId && s.version === scenarioVersion));
    const num = (v: string) => v.split('.').map(Number);
    matches.sort((a, b) => {
      const [x, y] = [num(a.version), num(b.version)];
      for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
      return a.id < b.id ? -1 : 1;
    });
    return matches[0];
  }
  list(): Rubric[] {
    return [...this.byKey.values()];
  }
}

/** Loads `<dir>/<rubric-id>/<version>.json`. Any invalid file fails the whole load. */
export function loadRubricDirectory(scenarios: ScenarioRegistry, dir: string = DEFAULT_RUBRIC_DIR): RubricRegistry {
  const rubrics: Rubric[] = [];
  const problems: string[] = [];
  for (const rubricId of readdirSync(dir)) {
    const folder = join(dir, rubricId);
    if (!statSync(folder).isDirectory()) continue;
    for (const file of readdirSync(folder).filter((f) => f.endsWith('.json'))) {
      const source = `${rubricId}/${file}`;
      try {
        const r = parseRubric(JSON.parse(readFileSync(join(folder, file), 'utf8')), source, scenarios);
        if (r.id !== rubricId) problems.push(`${source}: id "${r.id}" does not match folder name`);
        else if (`${r.version}.json` !== file) problems.push(`${source}: version "${r.version}" does not match file name`);
        else rubrics.push(r);
      } catch (err) {
        if (err instanceof RubricValidationError) problems.push(...err.issues.map((i) => `${source}: ${i}`));
        else problems.push(`${source}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  if (problems.length > 0) throw new RubricValidationError(dir, problems);
  return new RubricRegistry(rubrics);
}
