import { z } from 'zod';

/**
 * Versioned scenario definition (requirements R3, R4). Scenario files are data, validated by
 * this schema plus semantic checks. The engine treats a validated definition as the only
 * source of scenario truth; the LLM never changes it.
 */

const id = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/, 'must be lowercase letters, digits and dashes');
const semver = z.string().regex(/^\d+\.\d+\.\d+$/, 'must be a semantic version like 1.0.0');
const text = z.string().trim().min(1);

export type Condition =
  | { always: true }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { signal: string }
  | { var: string; gte?: number | undefined; lte?: number | undefined }
  | { stage: string[] }
  | { factDisclosed: string }
  | { traineeTurnsAtLeast: number };

export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.strictObject({ always: z.literal(true) }),
    z.strictObject({ all: z.array(ConditionSchema).min(1) }),
    z.strictObject({ any: z.array(ConditionSchema).min(1) }),
    z.strictObject({ not: ConditionSchema }),
    z.strictObject({ signal: id }),
    z
      .strictObject({ var: id, gte: z.number().optional(), lte: z.number().optional() })
      .refine((c) => c.gte !== undefined || c.lte !== undefined, 'var condition needs gte or lte'),
    z.strictObject({ stage: z.array(id).min(1) }),
    z.strictObject({ factDisclosed: id }),
    z.strictObject({ traineeTurnsAtLeast: z.number().int().min(0) }),
  ]),
);

const Effect = z.union([
  z.strictObject({ var: id, add: z.number() }),
  z.strictObject({ var: id, set: z.number() }),
]);
export type Effect = z.infer<typeof Effect>;

export const ScenarioDefinitionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id,
  version: semver,
  title: text,
  summary: text,
  /** Explicit attestation that every person, organization and incident is invented. */
  fictional: z.literal(true),
  learningObjectives: z.array(z.strictObject({ id, description: text })).min(1),
  environment: z.strictObject({ organization: text, setting: text, background: text }),
  characters: z.array(z.strictObject({ id, name: text, role: text })).min(1),
  initialCharacter: id,
  variables: z.array(
    z.strictObject({ id, description: text, initial: z.number(), min: z.number(), max: z.number() }),
  ),
  /** Vocabulary of observable trainee behaviors the engine accepts. Anything else is rejected. */
  signals: z.array(z.strictObject({ id, description: text })),
  stages: z.array(z.strictObject({ id, description: text, terminal: z.boolean().default(false) })).min(2),
  initialStage: id,
  facts: z.array(
    z.strictObject({
      id,
      text,
      visibility: z.enum(['known', 'hidden']),
      knownBy: z.array(id).min(1),
      disclosure: ConditionSchema.optional(),
      /**
       * Lowercase phrases that reveal this fact if spoken. Model output containing one while
       * the fact is not authorized is rejected (AC4.3).
       */
      leakPhrases: z.array(z.string().trim().min(3)).default([]),
    }),
  ),
  rules: z.array(
    z.strictObject({ id, description: text, when: ConditionSchema, effects: z.array(Effect).min(1), once: z.boolean().default(false) }),
  ),
  transitions: z.array(
    z.strictObject({ id, from: z.array(id).min(1), to: id, when: ConditionSchema, reason: text }),
  ),
  outcomes: z
    .array(
      z.strictObject({ id, kind: z.enum(['success', 'partial', 'failure']), description: text, when: ConditionSchema }),
    )
    .min(1),
  /** Authorized character handoffs (R6). Only listed from/to pairs can happen, and only when `when` holds. */
  handoffs: z
    .array(z.strictObject({ id, from: id, to: id, when: ConditionSchema, reason: text }))
    .default([]),
});

export type ScenarioDefinition = z.infer<typeof ScenarioDefinitionSchema>;

export class ScenarioValidationError extends Error {
  constructor(
    public readonly source: string,
    public readonly issues: string[],
  ) {
    super(`Invalid scenario ${source}:\n- ${issues.join('\n- ')}`);
    this.name = 'ScenarioValidationError';
  }
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const v of values) (seen.has(v) ? dup : seen).add(v);
  return [...dup];
}

/** Cross-reference checks that a schema alone cannot express. Returns path-level messages. */
export function semanticIssues(def: ScenarioDefinition): string[] {
  const issues: string[] = [];
  const stages = new Map(def.stages.map((s) => [s.id, s]));
  const chars = new Set(def.characters.map((c) => c.id));
  const vars = new Set(def.variables.map((v) => v.id));
  const signals = new Set(def.signals.map((s) => s.id));
  const facts = new Set(def.facts.map((f) => f.id));

  const lists: [string, { id: string }[]][] = [
    ['learningObjectives', def.learningObjectives],
    ['characters', def.characters],
    ['variables', def.variables],
    ['signals', def.signals],
    ['stages', def.stages],
    ['facts', def.facts],
    ['rules', def.rules],
    ['transitions', def.transitions],
    ['outcomes', def.outcomes],
  ];
  for (const [name, list] of lists) {
    for (const d of duplicates(list.map((x) => x.id))) issues.push(`${name}: duplicate id "${d}"`);
  }

  const initial = stages.get(def.initialStage);
  if (!initial) issues.push(`initialStage: unknown stage "${def.initialStage}"`);
  else if (initial.terminal) issues.push('initialStage: must not be a terminal stage');
  if (!chars.has(def.initialCharacter)) issues.push(`initialCharacter: unknown character "${def.initialCharacter}"`);
  if (!def.stages.some((s) => s.terminal)) issues.push('stages: at least one stage must be terminal');

  def.variables.forEach((v, i) => {
    if (v.min > v.max) issues.push(`variables[${String(i)}]: min is greater than max`);
    if (v.initial < v.min || v.initial > v.max) issues.push(`variables[${String(i)}].initial: outside min..max`);
  });

  const checkCondition = (c: Condition, path: string): void => {
    if ('all' in c) c.all.forEach((x, i) => { checkCondition(x, `${path}.all[${String(i)}]`); });
    else if ('any' in c) c.any.forEach((x, i) => { checkCondition(x, `${path}.any[${String(i)}]`); });
    else if ('not' in c) checkCondition(c.not, `${path}.not`);
    else if ('signal' in c) {
      if (!signals.has(c.signal)) issues.push(`${path}.signal: unknown signal "${c.signal}"`);
    } else if ('var' in c) {
      if (!vars.has(c.var)) issues.push(`${path}.var: unknown variable "${c.var}"`);
    } else if ('stage' in c) {
      c.stage.forEach((s, i) => {
        if (!stages.has(s)) issues.push(`${path}.stage[${String(i)}]: unknown stage "${s}"`);
      });
    } else if ('factDisclosed' in c) {
      if (!facts.has(c.factDisclosed)) issues.push(`${path}.factDisclosed: unknown fact "${c.factDisclosed}"`);
    }
  };

  def.facts.forEach((f, i) => {
    f.knownBy.forEach((c, j) => {
      if (!chars.has(c)) issues.push(`facts[${String(i)}].knownBy[${String(j)}]: unknown character "${c}"`);
    });
    if (f.visibility === 'hidden' && !f.disclosure) issues.push(`facts[${String(i)}].disclosure: required for hidden facts`);
    if (f.visibility === 'known' && f.disclosure) issues.push(`facts[${String(i)}].disclosure: not allowed for known facts`);
    if (f.disclosure) checkCondition(f.disclosure, `facts[${String(i)}].disclosure`);
    if (f.visibility === 'hidden' && f.leakPhrases.length === 0) {
      issues.push(`facts[${String(i)}].leakPhrases: hidden facts need at least one leak phrase`);
    }
    f.leakPhrases.forEach((p, j) => {
      if (p !== p.toLowerCase()) issues.push(`facts[${String(i)}].leakPhrases[${String(j)}]: must be lowercase`);
    });
  });

  def.rules.forEach((r, i) => {
    checkCondition(r.when, `rules[${String(i)}].when`);
    r.effects.forEach((e, j) => {
      if (!vars.has(e.var)) issues.push(`rules[${String(i)}].effects[${String(j)}].var: unknown variable "${e.var}"`);
    });
  });

  def.transitions.forEach((t, i) => {
    t.from.forEach((f, j) => {
      const s = stages.get(f);
      if (!s) issues.push(`transitions[${String(i)}].from[${String(j)}]: unknown stage "${f}"`);
      else if (s.terminal) issues.push(`transitions[${String(i)}].from[${String(j)}]: terminal stage "${f}" cannot have outgoing transitions`);
    });
    if (!stages.has(t.to)) issues.push(`transitions[${String(i)}].to: unknown stage "${t.to}"`);
    if (t.from.includes(t.to)) issues.push(`transitions[${String(i)}]: a stage cannot transition to itself`);
    checkCondition(t.when, `transitions[${String(i)}].when`);
  });

  def.outcomes.forEach((o, i) => { checkCondition(o.when, `outcomes[${String(i)}].when`); });
  for (const d of duplicates(def.handoffs.map((h) => h.id))) issues.push(`handoffs: duplicate id "${d}"`);
  def.handoffs.forEach((h, i) => {
    const p = `handoffs[${String(i)}]`;
    if (!chars.has(h.from)) issues.push(`${p}.from: unknown character "${h.from}"`);
    if (!chars.has(h.to)) issues.push(`${p}.to: unknown character "${h.to}"`);
    if (h.from === h.to) issues.push(`${p}: a character cannot hand off to itself`);
    checkCondition(h.when, `${p}.when`);
  });
  const last = def.outcomes.at(-1);
  if (last && !('always' in last.when)) {
    issues.push(`outcomes[${String(def.outcomes.length - 1)}].when: the last outcome must be {"always": true} so every ending has an outcome`);
  }
  return issues;
}

/** Parses and validates a scenario. Throws ScenarioValidationError with path-level issues. */
export function parseScenario(raw: unknown, source: string): ScenarioDefinition {
  const parsed = ScenarioDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ScenarioValidationError(
      source,
      parsed.error.issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`),
    );
  }
  const issues = semanticIssues(parsed.data);
  if (issues.length > 0) throw new ScenarioValidationError(source, issues);
  return parsed.data;
}
