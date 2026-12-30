import { z } from 'zod';
import { POLICY_PATTERNS } from '../characters/output.js';
import { parsePersona, personaScenarioIssues, type Persona, type PersonaRegistry } from '../characters/persona.js';
import { ScenarioRegistry } from '../scenarios/registry.js';
import { parseScenario, ScenarioValidationError, type ScenarioDefinition } from '../scenarios/schema.js';
import { parseRubric, RubricValidationError, type Rubric, type RubricRegistry } from '../scoring/rubric.js';

/**
 * G11 scenario drafts (decision 0012). A draft holds everything that ships together: the
 * scenario, one persona per character, and an optional rubric. Drafts are checked with the same
 * rules as startup, are never loaded by calls, and reach production only through the CLI
 * export, the publish step and a git commit.
 */
export const MAX_DRAFT_PERSONAS = 12;

export const DraftContentSchema = z.strictObject({
  scenario: z.unknown(),
  personas: z.array(z.unknown()).max(MAX_DRAFT_PERSONAS),
  rubric: z.unknown().optional(),
});
export type DraftContent = z.infer<typeof DraftContentSchema>;

export interface DraftCheck {
  /** Set when the scenario part parsed. */
  scenario: { id: string; version: string; title: string } | undefined;
  /** Problems block export; each starts with the part (`scenario`, `personas[i]`, `rubric`). */
  issues: string[];
  /** Possible real-world contact details; shown, never blocking. */
  warnings: string[];
  valid: boolean;
}

export interface DraftCheckContext {
  /** Everything in scenarios/ (published or not): a draft may not reuse one of these versions. */
  registry: ScenarioRegistry;
  rubrics: RubricRegistry;
}

/** All strings in a JSON value with their paths. */
function strings(value: unknown, path: string, out: [string, string][]): void {
  if (typeof value === 'string') out.push([path, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => { strings(v, `${path}[${String(i)}]`, out); });
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) strings(v, path === '' ? k : `${path}.${k}`, out);
  }
}

/** Web addresses and phone-number-like digit runs, the same patterns as the model-output policy. */
export function contentWarnings(content: DraftContent): string[] {
  const found: [string, string][] = [];
  strings(content, '', found);
  return found
    .filter(([, text]) => POLICY_PATTERNS.some((p) => p.test(text)))
    .map(([path]) => `${path}: looks like a web address, phone number or real-world claim; scenario content must be fictional`);
}

export function checkDraft(content: DraftContent, ctx: DraftCheckContext): DraftCheck {
  const issues: string[] = [];
  let def: ScenarioDefinition | undefined;
  try {
    def = parseScenario(content.scenario, 'draft');
  } catch (err) {
    if (!(err instanceof ScenarioValidationError)) throw err;
    issues.push(...err.issues.map((i) => `scenario: ${i}`));
  }
  if (def && ctx.registry.get(def.id, def.version)) {
    issues.push(`scenario: version ${def.id}@${def.version} already exists in scenarios/; use a new version number`);
  }

  // Personas: each must parse, belong to this scenario version, and cover every character once.
  const personas: Persona[] = [];
  content.personas.forEach((raw, i) => {
    const r = parsePersona(raw);
    const label = `personas[${String(i)}]${r.persona ? ` (${r.persona.id})` : ''}`;
    if (!r.persona) {
      issues.push(...r.issues.map((x) => `${label}: ${x}`));
      return;
    }
    personas.push(r.persona);
    if (!def) return;
    if (r.persona.scenarioId !== def.id || r.persona.scenarioVersion !== def.version) {
      issues.push(`${label}: scenarioId and scenarioVersion must be ${def.id} and ${def.version}`);
    } else {
      issues.push(...personaScenarioIssues(r.persona, def).map((x) => `${label}: ${x}`));
    }
  });
  if (def) {
    for (const c of def.characters) {
      const n = personas.filter((p) => p.id === c.id).length;
      if (n === 0) issues.push(`personas: character "${c.id}" has no persona`);
      if (n > 1) issues.push(`personas: character "${c.id}" has ${String(n)} personas; keep one`);
    }
  }

  // Rubric: checked against the loaded scenarios plus this draft's scenario.
  if (content.rubric !== undefined) {
    if (!def) {
      issues.push('rubric: fix the scenario first; the rubric is checked against it');
    } else {
      let rubric: Rubric | undefined;
      try {
        const extended = new ScenarioRegistry([...ctx.registry.list().filter((d) => !(d.id === def.id && d.version === def.version)), def]);
        rubric = parseRubric(content.rubric, 'draft rubric', extended);
      } catch (err) {
        if (!(err instanceof RubricValidationError)) throw err;
        issues.push(...err.issues.map((i) => `rubric: ${i}`));
      }
      if (rubric) {
        if (!rubric.scenarios.some((s) => s.id === def.id && s.version === def.version)) {
          issues.push(`rubric: scenarios must include ${def.id}@${def.version}`);
        }
        if (ctx.rubrics.get(rubric.id, rubric.version)) {
          issues.push(`rubric: version ${rubric.id}@${rubric.version} already exists in rubrics/; use a new version number`);
        }
      }
    }
  }
  return {
    scenario: def ? { id: def.id, version: def.version, title: def.title } : undefined,
    issues,
    warnings: contentWarnings(content),
    valid: issues.length === 0,
  };
}

/** Copies a published version as a new draft version; every version reference is updated. */
export function draftFromPublished(
  def: ScenarioDefinition,
  personas: PersonaRegistry,
  rubrics: RubricRegistry,
  newVersion: string,
): DraftContent {
  const rubric = rubrics.forScenario(def.id, def.version);
  return {
    scenario: { ...structuredClone(def), version: newVersion },
    personas: def.characters.map((c) => {
      const p = personas.get(def.id, def.version, c.id);
      return p ? { ...structuredClone(p), scenarioVersion: newVersion } : blankPersona(def.id, newVersion, c.id, c.name);
    }),
    ...(rubric ? { rubric: { ...structuredClone(rubric), version: newVersion, scenarios: [{ id: def.id, version: newVersion }] } } : {}),
  };
}

/** A persona sheet with placeholder lines for the author to replace. Valid as it is. */
export function blankPersona(scenarioId: string, scenarioVersion: string, id: string, name: string): Persona {
  return {
    schemaVersion: 1,
    id,
    scenarioId,
    scenarioVersion,
    name,
    fictionalIdentity: `${name}, a fictional character. Replace this description.`,
    voice: {},
    speakingStyle: ['Short, plain sentences.'],
    traits: ['calm'],
    motivations: ['resolve the situation'],
    concerns: ['being misunderstood'],
    emotionalPresentation: 'Calm at first; reacts to how the caller treats them.',
    communicationPreferences: ['prefers direct questions'],
    goals: ['reach an agreement'],
    constraints: ['Never threaten anyone or mention violence.', 'Never mention real companies, people or places.'],
    fallbackLines: ['Go on.', 'I am listening.', 'What do you want to say?'],
    clarificationLines: ['Sorry, say that again?', 'I did not catch that.'],
    silenceLines: ['Are you still there?', 'I am waiting.'],
    closingLines: { success: 'All right. We have a deal.', partial: 'Fine, for now.', failure: 'We are done here.' },
    handoff: { bridgeLine: 'Hold on, I will pass you over.', refusalLines: ['There is no one else to talk to.'], greeting: `${name} here. Go ahead.` },
    maxSpeechChars: 260,
  };
}

/** Starter template: a small valid scenario with two characters and a handoff. */
export function blankDraft(): DraftContent {
  const scenario = {
    schemaVersion: 1,
    id: 'new-scenario',
    version: '1.0.0',
    title: 'New scenario (replace this title)',
    summary: 'Describe the situation and what the trainee must do. All content must be fictional.',
    fictional: true,
    learningObjectives: [{ id: 'lo-acknowledge', description: 'Acknowledge the other side to lower tension.' }],
    environment: { organization: 'A fictional organization', setting: 'Where and when the call happens.', background: 'What has happened so far.' },
    characters: [
      { id: 'first-character', name: 'First Character', role: 'Opens the call.' },
      { id: 'second-character', name: 'Second Character', role: 'Joins when the trainee asks for someone else.' },
    ],
    initialCharacter: 'first-character',
    variables: [{ id: 'trust', description: 'How much the other side trusts the trainee.', initial: 2, min: 0, max: 10 }],
    signals: [
      { id: 'acknowledged-emotion', description: 'The trainee acknowledges the other side.' },
      { id: 'requested-supervisor', description: 'The trainee asks for someone else.' },
    ],
    stages: [
      { id: 'opening', description: 'The call starts.' },
      { id: 'talking', description: 'The trainee works on the problem.' },
      { id: 'resolved', description: 'An agreement is reached.', terminal: true },
    ],
    initialStage: 'opening',
    facts: [],
    rules: [{ id: 'empathy-builds-trust', description: 'Acknowledging builds trust.', when: { signal: 'acknowledged-emotion' }, effects: [{ var: 'trust', add: 1 }] }],
    transitions: [
      { id: 'start', from: ['opening'], to: 'talking', when: { traineeTurnsAtLeast: 1 }, reason: 'The trainee spoke.' },
      { id: 'resolve', from: ['talking'], to: 'resolved', when: { var: 'trust', gte: 6 }, reason: 'Trust reached 6.' },
    ],
    outcomes: [
      { id: 'agreement', kind: 'success', description: 'An agreement was reached.', when: { stage: ['resolved'] } },
      { id: 'no-agreement', kind: 'failure', description: 'No agreement.', when: { always: true } },
    ],
    handoffs: [{ id: 'bring-in-second', from: 'first-character', to: 'second-character', when: { stage: ['talking'] }, reason: 'The trainee asked for someone else.' }],
  };
  return {
    scenario,
    personas: [blankPersona('new-scenario', '1.0.0', 'first-character', 'First Character'), blankPersona('new-scenario', '1.0.0', 'second-character', 'Second Character')],
  };
}
