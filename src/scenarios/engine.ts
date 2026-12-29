import { createHash } from 'node:crypto';
import { evaluate, type ConditionContext } from './conditions.js';
import type { ScenarioDefinition } from './schema.js';

/**
 * Scenario state machine (design.md section 3.2). `reduce` is a pure function:
 * the same definition and the same ordered events always produce the same state.
 * Time and randomness never enter the reducer.
 */

export interface ScenarioState {
  scenarioId: string;
  scenarioVersion: string;
  stage: string;
  status: 'running' | 'paused' | 'completed';
  activeCharacter: string;
  variables: Record<string, number>;
  disclosedFacts: string[];
  firedRules: string[];
  traineeTurns: number;
  npcTurns: number;
  restarts: number;
  outcome: { id: string; kind: 'success' | 'partial' | 'failure' } | null;
  /** Set between an authorized handoff and its completion or failure. */
  pendingHandoff: { handoffId: string; from: string; to: string } | null;
  lastSeq: number;
}

/** Inputs to the engine. `seq` is assigned by the caller and must increase by exactly one. */
export type ScenarioEventBody =
  | { type: 'trainee_turn'; signals: string[] }
  | { type: 'npc_turn' }
  | { type: 'transition_requested'; to: string; reason: string }
  | { type: 'fact_disclosure_requested'; factId: string; turnId: string }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'restart'; reason: string }
  | { type: 'handoff_requested'; reason: string }
  | { type: 'handoff_completed'; handoffId: string }
  | { type: 'handoff_failed'; handoffId: string; reason: string };

export type ScenarioEvent = ScenarioEventBody & { seq: number };

/** Derived, auditable records explaining what the engine did with an event. */
export type EngineRecord =
  | { kind: 'turn_counted'; turnId: string; speaker: 'trainee' | 'npc' }
  | { kind: 'rule_fired'; ruleId: string; changes: { var: string; from: number; to: number }[] }
  | { kind: 'transition'; transitionId: string; from: string; to: string; reason: string; trigger: 'automatic' | 'requested' }
  | { kind: 'transition_rejected'; to: string; reason: 'no_transition' | 'condition_not_met' | 'not_running' }
  | { kind: 'fact_disclosed'; factId: string; turnId: string }
  | {
      kind: 'fact_disclosure_rejected';
      factId: string;
      reason: 'unknown_fact' | 'not_known_by_character' | 'condition_not_met' | 'already_disclosed' | 'not_running';
    }
  | { kind: 'outcome'; outcomeId: string; outcomeKind: 'success' | 'partial' | 'failure' }
  | { kind: 'paused' }
  | { kind: 'resumed' }
  | { kind: 'restarted'; reason: string }
  | { kind: 'handoff_authorized'; handoffId: string; from: string; to: string; reason: string }
  | { kind: 'handoff_rejected'; from: string; reason: 'no_rule' | 'condition_not_met' | 'already_pending' | 'not_running' }
  | { kind: 'handoff_completed'; handoffId: string; from: string; to: string }
  | { kind: 'handoff_failed'; handoffId: string; reason: string }
  | { kind: 'event_rejected'; reason: string };

export interface ReduceResult {
  state: ScenarioState;
  records: (EngineRecord & { triggeringSeq: number })[];
}

export class EventOrderError extends Error {
  constructor(expected: number, got: number) {
    super(`Scenario event out of order: expected seq ${String(expected)}, got ${String(got)}`);
    this.name = 'EventOrderError';
  }
}

export function initialState(def: ScenarioDefinition): ScenarioState {
  return {
    scenarioId: def.id,
    scenarioVersion: def.version,
    stage: def.initialStage,
    status: 'running',
    activeCharacter: def.initialCharacter,
    variables: Object.fromEntries(def.variables.map((v) => [v.id, v.initial])),
    disclosedFacts: [],
    firedRules: [],
    traineeTurns: 0,
    npcTurns: 0,
    restarts: 0,
    outcome: null,
    pendingHandoff: null,
    lastSeq: 0,
  };
}

function clone(s: ScenarioState): ScenarioState {
  return {
    ...s,
    variables: { ...s.variables },
    disclosedFacts: [...s.disclosedFacts],
    firedRules: [...s.firedRules],
    outcome: s.outcome ? { ...s.outcome } : null,
    pendingHandoff: s.pendingHandoff ? { ...s.pendingHandoff } : null,
  };
}

function ctxOf(s: ScenarioState, signals: readonly string[]): ConditionContext {
  return {
    stage: s.stage,
    variables: s.variables,
    disclosedFacts: s.disclosedFacts,
    traineeTurns: s.traineeTurns,
    signals,
  };
}

function isTerminalStage(def: ScenarioDefinition, stage: string): boolean {
  return def.stages.some((s) => s.id === stage && s.terminal);
}

/** Moves to a stage and, for terminal stages, sets the outcome. Outcomes exist only at terminal stages. */
function enterStage(def: ScenarioDefinition, s: ScenarioState, to: string, out: EngineRecord[]): void {
  s.stage = to;
  if (!isTerminalStage(def, to)) return;
  s.status = 'completed';
  const ctx = ctxOf(s, []);
  // Validation guarantees the last outcome is {always: true}, so one always matches.
  const outcome = def.outcomes.find((o) => evaluate(o.when, ctx));
  if (outcome) {
    s.outcome = { id: outcome.id, kind: outcome.kind };
    out.push({ kind: 'outcome', outcomeId: outcome.id, outcomeKind: outcome.kind });
  }
}

export function reduce(def: ScenarioDefinition, prev: ScenarioState, event: ScenarioEvent): ReduceResult {
  if (event.seq !== prev.lastSeq + 1) throw new EventOrderError(prev.lastSeq + 1, event.seq);
  const s = clone(prev);
  s.lastSeq = event.seq;
  const out: EngineRecord[] = [];

  const reject = (reason: string): ReduceResult => ({
    state: { ...clone(prev), lastSeq: event.seq },
    records: [{ kind: 'event_rejected', reason, triggeringSeq: event.seq }],
  });

  switch (event.type) {
    case 'restart': {
      const fresh = initialState(def);
      fresh.restarts = prev.restarts + 1;
      fresh.lastSeq = event.seq;
      return { state: fresh, records: [{ kind: 'restarted', reason: event.reason, triggeringSeq: event.seq }] };
    }
    case 'pause': {
      if (s.status !== 'running') return reject(`cannot pause while ${s.status}`);
      s.status = 'paused';
      out.push({ kind: 'paused' });
      break;
    }
    case 'resume': {
      if (s.status !== 'paused') return reject(`cannot resume while ${s.status}`);
      s.status = 'running';
      out.push({ kind: 'resumed' });
      break;
    }
    case 'npc_turn': {
      if (s.status !== 'running') return reject(`npc turn while ${s.status}`);
      s.npcTurns += 1;
      out.push({ kind: 'turn_counted', turnId: `N${String(event.seq)}`, speaker: 'npc' });
      break;
    }
    case 'trainee_turn': {
      if (s.status !== 'running') return reject(`trainee turn while ${s.status}`);
      const known = new Set(def.signals.map((x) => x.id));
      const unknown = event.signals.filter((x) => !known.has(x));
      if (unknown.length > 0) return reject(`unknown signals: ${unknown.join(', ')}`);
      const signals = [...new Set(event.signals)].sort();

      s.traineeTurns += 1;
      out.push({ kind: 'turn_counted', turnId: `T${String(event.seq)}`, speaker: 'trainee' });

      for (const rule of def.rules) {
        if (rule.once && s.firedRules.includes(rule.id)) continue;
        if (!evaluate(rule.when, ctxOf(s, signals))) continue;
        const changes: { var: string; from: number; to: number }[] = [];
        for (const e of rule.effects) {
          const spec = def.variables.find((v) => v.id === e.var);
          if (!spec) continue;
          const from = s.variables[e.var] ?? spec.initial;
          const raw = 'add' in e ? from + e.add : e.set;
          const to = Math.min(spec.max, Math.max(spec.min, raw));
          s.variables[e.var] = to;
          changes.push({ var: e.var, from, to });
        }
        if (rule.once) s.firedRules.push(rule.id);
        out.push({ kind: 'rule_fired', ruleId: rule.id, changes });
      }

      // At most one automatic transition per event, in definition order.
      const ctx = ctxOf(s, signals);
      const t = def.transitions.find((x) => x.from.includes(s.stage) && evaluate(x.when, ctx));
      if (t) {
        const from = s.stage;
        out.push({ kind: 'transition', transitionId: t.id, from, to: t.to, reason: t.reason, trigger: 'automatic' });
        enterStage(def, s, t.to, out);
      }
      break;
    }
    case 'transition_requested': {
      if (s.status !== 'running') {
        out.push({ kind: 'transition_rejected', to: event.to, reason: 'not_running' });
        break;
      }
      const candidates = def.transitions.filter((x) => x.from.includes(s.stage) && x.to === event.to);
      if (candidates.length === 0) {
        out.push({ kind: 'transition_rejected', to: event.to, reason: 'no_transition' });
        break;
      }
      const ctx = ctxOf(s, []);
      const t = candidates.find((x) => evaluate(x.when, ctx));
      if (!t) {
        out.push({ kind: 'transition_rejected', to: event.to, reason: 'condition_not_met' });
        break;
      }
      const from = s.stage;
      out.push({ kind: 'transition', transitionId: t.id, from, to: t.to, reason: t.reason, trigger: 'requested' });
      enterStage(def, s, t.to, out);
      break;
    }
    case 'fact_disclosure_requested': {
      const fact = def.facts.find((f) => f.id === event.factId);
      let reason: 'unknown_fact' | 'not_known_by_character' | 'condition_not_met' | 'already_disclosed' | 'not_running' | undefined;
      if (s.status !== 'running') reason = 'not_running';
      else if (!fact) reason = 'unknown_fact';
      else if (!fact.knownBy.includes(s.activeCharacter)) reason = 'not_known_by_character';
      else if (s.disclosedFacts.includes(fact.id)) reason = 'already_disclosed';
      else if (fact.visibility === 'hidden' && fact.disclosure && !evaluate(fact.disclosure, ctxOf(s, []))) {
        reason = 'condition_not_met';
      }
      if (reason) {
        out.push({ kind: 'fact_disclosure_rejected', factId: event.factId, reason });
        break;
      }
      s.disclosedFacts.push(event.factId);
      out.push({ kind: 'fact_disclosed', factId: event.factId, turnId: event.turnId });
      break;
    }
    case 'handoff_requested': {
      const from = s.activeCharacter;
      if (s.status !== 'running') {
        out.push({ kind: 'handoff_rejected', from, reason: 'not_running' });
        break;
      }
      if (s.pendingHandoff) {
        out.push({ kind: 'handoff_rejected', from, reason: 'already_pending' });
        break;
      }
      const rules = def.handoffs.filter((h) => h.from === from);
      if (rules.length === 0) {
        out.push({ kind: 'handoff_rejected', from, reason: 'no_rule' });
        break;
      }
      const rule = rules.find((h) => evaluate(h.when, ctxOf(s, [])));
      if (!rule) {
        out.push({ kind: 'handoff_rejected', from, reason: 'condition_not_met' });
        break;
      }
      s.pendingHandoff = { handoffId: `${rule.id}@${String(event.seq)}`, from, to: rule.to };
      out.push({ kind: 'handoff_authorized', handoffId: s.pendingHandoff.handoffId, from, to: rule.to, reason: rule.reason });
      break;
    }
    case 'handoff_completed': {
      const p = s.pendingHandoff;
      if (p?.handoffId !== event.handoffId) return reject('no matching pending handoff');
      s.activeCharacter = p.to;
      s.pendingHandoff = null;
      out.push({ kind: 'handoff_completed', handoffId: p.handoffId, from: p.from, to: p.to });
      break;
    }
    case 'handoff_failed': {
      const p = s.pendingHandoff;
      if (p?.handoffId !== event.handoffId) return reject('no matching pending handoff');
      s.pendingHandoff = null;
      out.push({ kind: 'handoff_failed', handoffId: p.handoffId, reason: event.reason });
      break;
    }
  }

  return { state: s, records: out.map((r) => ({ ...r, triggeringSeq: event.seq })) };
}

/** Folds events from the initial state. Throws EventOrderError on gaps or reordering. */
export function replay(def: ScenarioDefinition, events: readonly ScenarioEvent[]): ScenarioState {
  let s = initialState(def);
  for (const e of events) s = reduce(def, s, e).state;
  return s;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Stable SHA-256 of the state, independent of key order. */
export function stateHash(s: ScenarioState): string {
  return createHash('sha256').update(canonical(s)).digest('hex');
}

export interface AuthorizedFact {
  id: string;
  text: string;
}

/**
 * Facts the active character may state right now:
 * - facts already disclosed in this call (said aloud, so shared with every character after a handoff),
 * - known facts of the active character,
 * - hidden facts of the active character whose disclosure condition holds.
 * Hidden facts outside this list must never reach a prompt or the caller (AC4.1, AC6.3).
 */
export function authorizedFacts(def: ScenarioDefinition, s: ScenarioState): AuthorizedFact[] {
  const ctx = ctxOf(s, []);
  return def.facts
    .filter(
      (f) =>
        s.disclosedFacts.includes(f.id) ||
        (f.knownBy.includes(s.activeCharacter) &&
          (f.visibility === 'known' || (f.disclosure !== undefined && evaluate(f.disclosure, ctx)))),
    )
    .map((f) => ({ id: f.id, text: f.text }));
}
