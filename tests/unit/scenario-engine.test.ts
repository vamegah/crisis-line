import { describe, expect, it } from 'vitest';
import {
  authorizedFacts,
  EventOrderError,
  initialState,
  reduce,
  replay,
  stateHash,
  type ScenarioEvent,
  type ScenarioEventBody,
  type ScenarioState,
} from '../../src/scenarios/engine.js';
import { demoScenario } from '../helpers.js';

const def = demoScenario();

/** Applies bodies in order with consecutive seq numbers. */
function run(bodies: ScenarioEventBody[], from: ScenarioState = initialState(def)) {
  let state = from;
  const records = [];
  for (const b of bodies) {
    const r = reduce(def, state, { ...b, seq: state.lastSeq + 1 });
    state = r.state;
    records.push(...r.records);
  }
  return { state, records };
}

const turn = (...signals: string[]): ScenarioEventBody => ({ type: 'trainee_turn', signals });

/** A scripted path that reaches the success outcome. */
const successPath: ScenarioEventBody[] = [
  turn(), // introduction -> initial-contact
  turn('acknowledged-emotion'), // -> rapport-building, trust 3, tension 5
  turn('open-question'), // trust 4 -> information-gathering
  turn('asked-proof'),
  { type: 'fact_disclosure_requested', factId: 'stolen-data-scope', turnId: 'N5' }, // disclosed
  turn('summarized'), // trust 5 -> negotiation (transitions are evaluated on trainee turns)
  turn('acknowledged-emotion'), // trust 6, tension 4
  { type: 'fact_disclosure_requested', factId: 'deadline-flexibility', turnId: 'N8' },
  turn(), // -> resolved
];

describe('scenario engine (P2.2, AC3.3 to AC3.6)', () => {
  it('starts at the initial stage with initial variables', () => {
    const s = initialState(def);
    expect(s).toMatchObject({ stage: 'introduction', status: 'running', activeCharacter: 'mara-voss', outcome: null });
    expect(s.variables).toEqual({ trust: 2, tension: 6, 'proof-requested': 0, 'promises-made': 0 });
  });

  it('applies rule effects and clamps to the variable range', () => {
    const { state, records } = run([turn('acknowledged-emotion', 'open-question')]);
    expect(state.variables.trust).toBe(4);
    expect(state.variables.tension).toBe(5);
    expect(records.filter((r) => r.kind === 'rule_fired').map((r) => r.ruleId)).toEqual([
      'empathy-lowers-tension',
      'open-question-builds-trust',
    ]);
    const hostile = run(Array.from({ length: 4 }, () => turn('threatened-or-insulted'))).state;
    expect(hostile.variables.trust).toBe(0);
  });

  it('moves through valid transitions and records why (AC3.5)', () => {
    const { state, records } = run([turn(), turn('open-question')]);
    expect(state.stage).toBe('rapport-building');
    const transitions = records.filter((r) => r.kind === 'transition');
    expect(transitions).toEqual([
      expect.objectContaining({ transitionId: 'open-contact', from: 'introduction', to: 'initial-contact', trigger: 'automatic', triggeringSeq: 1 }),
      expect.objectContaining({ transitionId: 'begin-rapport', from: 'initial-contact', to: 'rapport-building', triggeringSeq: 2 }),
    ]);
  });

  it('rejects a requested transition that is not defined, leaving state unchanged (AC3.4)', () => {
    const before = run([turn()]).state;
    const r = reduce(def, before, { type: 'transition_requested', to: 'resolved', reason: 'model asked', seq: before.lastSeq + 1 });
    expect(r.records).toEqual([expect.objectContaining({ kind: 'transition_rejected', reason: 'no_transition' })]);
    expect({ ...r.state, lastSeq: before.lastSeq }).toEqual(before);
  });

  it('rejects a defined transition whose condition does not hold', () => {
    const s = run([turn(), turn('open-question')]).state; // rapport-building, trust 3
    const r = reduce(def, s, { type: 'transition_requested', to: 'information-gathering', reason: 'x', seq: s.lastSeq + 1 });
    expect(r.records[0]).toMatchObject({ kind: 'transition_rejected', reason: 'condition_not_met' });
    expect(r.state.stage).toBe('rapport-building');
  });

  it('rejects unknown signals so callers cannot invent behaviors', () => {
    const r = run([turn('mind-control')]);
    expect(r.records).toEqual([expect.objectContaining({ kind: 'event_rejected', reason: 'unknown signals: mind-control' })]);
    expect(r.state.traineeTurns).toBe(0);
  });

  it('refuses out-of-order events', () => {
    expect(() => reduce(def, initialState(def), { type: 'npc_turn', seq: 2 })).toThrow(EventOrderError);
  });

  it('reaches the success outcome only at a terminal stage', () => {
    const { state, records } = run(successPath);
    expect(state.stage).toBe('resolved');
    expect(state.status).toBe('completed');
    expect(state.outcome).toEqual({ id: 'extension-without-promises', kind: 'success' });
    expect(records.at(-1)).toMatchObject({ kind: 'outcome', outcomeId: 'extension-without-promises' });
  });

  it('gives a partial outcome when an unauthorized promise was made', () => {
    const path = [...successPath];
    path.splice(1, 0, turn('made-unauthorized-promise'));
    expect(run(path).state.outcome).toEqual({ id: 'extension-with-promises', kind: 'partial' });
  });

  it('collapses the talks when tension reaches the maximum', () => {
    const { state } = run([turn('threatened-or-insulted'), turn('threatened-or-insulted')]);
    expect(state.stage).toBe('talks-collapsed');
    expect(state.outcome).toEqual({ id: 'talks-collapsed', kind: 'failure' });
  });

  it('ignores turns after completion except restart', () => {
    const done = run(successPath).state;
    const after = run([turn('open-question')], done);
    expect(after.records[0]).toMatchObject({ kind: 'event_rejected' });
    expect(after.state.outcome).toEqual(done.outcome);
  });

  it('supports pause, resume and controlled restart (AC3.7)', () => {
    const { state, records } = run([turn(), { type: 'pause' }, turn('open-question'), { type: 'resume' }]);
    expect(records.map((r) => r.kind)).toEqual(['turn_counted', 'transition', 'paused', 'event_rejected', 'resumed']);
    expect(state.status).toBe('running');
    expect(state.traineeTurns).toBe(1);

    const restarted = run([{ type: 'restart', reason: 'trainer reset' }], state).state;
    expect(restarted).toMatchObject({ stage: 'introduction', traineeTurns: 0, restarts: 1, lastSeq: state.lastSeq + 1 });
  });

  it('replaying the same events gives the same state hash (AC3.3)', () => {
    const events: ScenarioEvent[] = successPath.map((b, i) => ({ ...b, seq: i + 1 }));
    const a = replay(def, events);
    const b = replay(def, structuredClone(events));
    expect(stateHash(a)).toBe(stateHash(b));
    expect(stateHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(stateHash(a)).not.toBe(stateHash(initialState(def)));
  });

  it('the state hash ignores key order', () => {
    const s = initialState(def);
    const reordered = Object.fromEntries(Object.entries(s).reverse()) as unknown as ScenarioState;
    expect(stateHash(reordered)).toBe(stateHash(s));
  });

  it('never sets an outcome outside a terminal stage (property test over random events)', () => {
    const signals = def.signals.map((s) => s.id);
    const stages = def.stages.map((s) => s.id);
    const facts = def.facts.map((f) => f.id);
    let seed = 12345;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const terminal = new Set(def.stages.filter((s) => s.terminal).map((s) => s.id));
    for (let run_ = 0; run_ < 200; run_++) {
      let s = initialState(def);
      for (let i = 0; i < 25; i++) {
        const k = rand(6);
        const body: ScenarioEventBody =
          k === 0
            ? { type: 'transition_requested', to: stages[rand(stages.length)] ?? 'resolved', reason: 'random' }
            : k === 1
              ? { type: 'fact_disclosure_requested', factId: facts[rand(facts.length)] ?? 'demand', turnId: 'x' }
              : k === 2
                ? { type: rand(2) === 0 ? 'pause' : 'resume' }
                : { type: 'trainee_turn', signals: [signals[rand(signals.length)] ?? 'open-question'] };
        s = reduce(def, s, { ...body, seq: s.lastSeq + 1 }).state;
        expect(s.outcome !== null).toBe(terminal.has(s.stage));
        expect(s.status === 'completed').toBe(terminal.has(s.stage));
        for (const v of def.variables) {
          const value = s.variables[v.id] ?? Number.NaN;
          expect(value).toBeGreaterThanOrEqual(v.min);
          expect(value).toBeLessThanOrEqual(v.max);
        }
      }
    }
  });
});

describe('fact disclosure (P2.3, AC4.1, AC4.2)', () => {
  const HIDDEN_TEXT = def.facts.find((f) => f.id === 'stolen-data-scope')?.text ?? '';

  it('keeps hidden facts out of the authorized list until their condition holds', () => {
    const start = initialState(def);
    const visible = authorizedFacts(def, start);
    expect(visible.map((f) => f.id)).toEqual(['group-name', 'demand', 'deadline']);
    // Canary: the hidden text must not appear anywhere in what a prompt builder would receive.
    expect(JSON.stringify(visible)).not.toContain(HIDDEN_TEXT);

    const ready = run([turn(), turn('acknowledged-emotion'), turn('asked-proof')]).state; // trust 3, proof 1
    expect(authorizedFacts(def, ready).map((f) => f.id)).toContain('stolen-data-scope');
  });

  it('rejects a disclosure request before the condition holds, and records the evidence turn after', () => {
    const early = run([{ type: 'fact_disclosure_requested', factId: 'stolen-data-scope', turnId: 'N1' }]);
    expect(early.records[0]).toMatchObject({ kind: 'fact_disclosure_rejected', reason: 'condition_not_met' });
    expect(early.state.disclosedFacts).toEqual([]);

    const later = run([
      turn(),
      turn('acknowledged-emotion'),
      turn('asked-proof'),
      { type: 'fact_disclosure_requested', factId: 'stolen-data-scope', turnId: 'N4' },
    ]);
    expect(later.records.at(-1)).toMatchObject({ kind: 'fact_disclosed', factId: 'stolen-data-scope', turnId: 'N4' });
    expect(later.state.disclosedFacts).toEqual(['stolen-data-scope']);
  });

  it('rejects facts the active character does not know, unknown facts and repeats', () => {
    const r = run([
      { type: 'fact_disclosure_requested', factId: 'crew-pressure', turnId: 'x' },
      { type: 'fact_disclosure_requested', factId: 'made-up-fact', turnId: 'x' },
      { type: 'fact_disclosure_requested', factId: 'demand', turnId: 'x' },
      { type: 'fact_disclosure_requested', factId: 'demand', turnId: 'x' },
    ]);
    expect(r.records.map((x) => (x.kind === 'fact_disclosure_rejected' ? x.reason : x.kind))).toEqual([
      'not_known_by_character',
      'unknown_fact',
      'fact_disclosed',
      'already_disclosed',
    ]);
  });
});
