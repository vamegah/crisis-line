import type { ScenarioState } from '../scenarios/engine.js';
import type { ScenarioDefinition } from '../scenarios/schema.js';

/**
 * Deterministic session summary built from scenario state only (P5.3). No model call and no
 * caller speech. Used in the prompt once older turns fall out of short-term memory, and
 * stored for long sessions under transcript consent and retention.
 *
 * It lists only facts already disclosed in the call, so it never carries a hidden fact.
 */
export function buildSessionSummary(def: ScenarioDefinition, state: ScenarioState): string {
  const name = (id: string) => def.characters.find((c) => c.id === id)?.name ?? id;
  const facts = def.facts.filter((f) => state.disclosedFacts.includes(f.id)).map((f) => f.text);
  const vars = def.variables.map((v) => `${v.id} ${String(state.variables[v.id] ?? v.initial)} of ${String(v.max)}`);
  const lines = [
    `Stage: ${state.stage}.`,
    `Speaking now: ${name(state.activeCharacter)}.`,
    `Turns so far: ${String(state.traineeTurns)} from the trainee, ${String(state.npcTurns)} from characters.`,
    `Current levels: ${vars.join(', ')}.`,
    facts.length > 0 ? `Already said aloud in this call: ${facts.join(' ')}` : 'No hidden facts have been disclosed yet.',
  ];
  return lines.join('\n');
}
