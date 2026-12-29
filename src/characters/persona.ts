import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { ScenarioRegistry } from '../scenarios/registry.js';

/**
 * Persona sheet (requirements R5, AC5.1). Structured data, not free prose, so behavior is
 * reproducible and auditable. Knowledge boundaries come from the scenario's facts
 * (`knownBy`), never from the persona file.
 */

const line = z.string().trim().min(1).max(300);
const list = z.array(line).min(1);

export const PersonaSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Must match a character id in the scenario. */
  id: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  scenarioId: z.string(),
  scenarioVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  name: line,
  fictionalIdentity: line,
  /** Optional TTS settings. Empty means the configured default voice. Values must be verified with Twilio first. */
  voice: z
    .strictObject({
      ttsProvider: z.enum(['Google', 'Amazon', 'ElevenLabs']).optional(),
      voice: z.string().min(1).optional(),
      language: z.string().min(2).optional(),
    })
    .default({}),
  speakingStyle: list,
  traits: list,
  motivations: list,
  concerns: list,
  emotionalPresentation: line,
  communicationPreferences: list,
  goals: list,
  constraints: list,
  /** Spoken when model output is missing or invalid. Rotated so the same line is not repeated. */
  fallbackLines: z.array(line).min(3),
  /** Spoken when the caller's speech could not be understood. */
  clarificationLines: z.array(line).min(2),
  /** Spoken when the caller goes quiet. */
  silenceLines: z.array(line).min(2),
  /** Appended when the scenario reaches an outcome. */
  closingLines: z.strictObject({ success: line, partial: line, failure: line }),
  /** Handoff lines (R6). Bridge: spoken before handing over. Refusal: spoken when a handoff is not authorized. Greeting: spoken when taking over. */
  handoff: z.strictObject({ bridgeLine: line, refusalLines: z.array(line).min(1), greeting: line }),
  maxSpeechChars: z.number().int().min(80).max(600).default(280),
});

export type Persona = z.infer<typeof PersonaSchema>;

export const DEFAULT_PERSONA_DIR = fileURLToPath(new URL('../../characters/', import.meta.url));

export class PersonaValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid personas:\n- ${issues.join('\n- ')}`);
    this.name = 'PersonaValidationError';
  }
}

export class PersonaRegistry {
  private readonly byKey = new Map<string, Persona>();

  constructor(personas: Persona[]) {
    for (const p of personas) this.byKey.set(`${p.scenarioId}@${p.scenarioVersion}#${p.id}`, p);
  }

  get(scenarioId: string, scenarioVersion: string, characterId: string): Persona | undefined {
    return this.byKey.get(`${scenarioId}@${scenarioVersion}#${characterId}`);
  }
}

/**
 * Loads every `*.json` persona and checks that each scenario character has exactly one persona
 * and each persona belongs to a loaded scenario character. Any problem fails the load.
 */
export function loadPersonaDirectory(scenarios: ScenarioRegistry, dir: string = DEFAULT_PERSONA_DIR): PersonaRegistry {
  const issues: string[] = [];
  const personas: Persona[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const parsed = PersonaSchema.safeParse(JSON.parse(readFileSync(join(dir, file), 'utf8')));
    if (!parsed.success) {
      issues.push(...parsed.error.issues.map((i) => `${file}: ${i.path.map(String).join('.') || '(root)'}: ${i.message}`));
      continue;
    }
    const p = parsed.data;
    if (`${p.id}.json` !== file) issues.push(`${file}: id "${p.id}" does not match file name`);
    const def = scenarios.get(p.scenarioId, p.scenarioVersion);
    if (!def) issues.push(`${file}: scenario ${p.scenarioId}@${p.scenarioVersion} is not loaded`);
    else if (!def.characters.some((c) => c.id === p.id)) issues.push(`${file}: "${p.id}" is not a character in that scenario`);
    else if (def.characters.find((c) => c.id === p.id)?.name !== p.name) issues.push(`${file}: name does not match the scenario`);
    personas.push(p);
  }
  const registry = new PersonaRegistry(personas);
  for (const def of scenarios.list()) {
    for (const c of def.characters) {
      if (!registry.get(def.id, def.version, c.id)) issues.push(`${def.id}@${def.version}: character "${c.id}" has no persona`);
    }
  }
  if (issues.length > 0) throw new PersonaValidationError(issues);
  return registry;
}

/** Deterministic rotation that never returns `avoid` when another line exists. */
export function pickLine(lines: readonly string[], index: number, avoid?: string): string {
  const n = lines.length;
  for (let k = 0; k < n; k++) {
    const candidate = lines[(index + k) % n];
    if (candidate !== undefined && candidate !== avoid) return candidate;
  }
  return lines[0] ?? '';
}
