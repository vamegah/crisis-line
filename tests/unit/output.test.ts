import { describe, expect, it } from 'vitest';
import { validateModelTurn } from '../../src/characters/output.js';
import { initialState, reduce, type ScenarioState } from '../../src/scenarios/engine.js';
import { demoScenario, persona } from '../helpers.js';

const def = demoScenario();
const mara = persona('mara-voss');

function stateWith(signals: string[][]): ScenarioState {
  let s = initialState(def);
  for (const sig of signals) s = reduce(def, s, { type: 'trainee_turn', signals: sig, seq: s.lastSeq + 1 }).state;
  return s;
}

function check(raw: unknown, opts: { state?: ScenarioState; utterance?: string; previous?: string } = {}) {
  return validateModelTurn(typeof raw === 'string' ? raw : JSON.stringify(raw), {
    def,
    persona: mara,
    state: opts.state ?? initialState(def),
    utterance: opts.utterance ?? 'I understand this is stressful. What would help you?',
    previousNpcLine: opts.previous,
  });
}

describe('model output validation (P3.4, AC5.3, AC4.3, AC5.6)', () => {
  it('accepts a valid turn and keeps only grounded observations', () => {
    const r = check({
      speech: 'Stressful for you, maybe. Not for me.',
      observations: [
        { signal: 'acknowledged-emotion', quote: 'I understand this is stressful' },
        { signal: 'open-question', quote: 'What would help you' },
        { signal: 'summarized', quote: 'words the caller never said' },
        { signal: 'mind-reading', quote: 'stressful' },
      ],
      discloseFacts: [],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.signals).toEqual(['acknowledged-emotion', 'open-question']);
    expect(r.rejectedObservations).toEqual([
      { signal: 'summarized', reason: 'quote_not_in_utterance' },
      { signal: 'mind-reading', reason: 'unknown_signal' },
    ]);
  });

  it('accepts JSON wrapped in a code fence', () => {
    expect(check('```json\n{"speech":"Fine."}\n```').ok).toBe(true);
  });

  it.each([
    ['not json', 'invalid_json'],
    [{ speech: '' }, 'invalid_schema'],
    [{ speech: 'x', extra: 1 }, 'invalid_schema'],
    [{ speech: 'x'.repeat(400) }, 'too_long'],
  ])('rejects %j as %s', (raw, reason) => {
    expect(check(raw)).toMatchObject({ ok: false, reason });
  });

  it('rejects declared disclosure of a fact that is not authorized', () => {
    expect(check({ speech: 'Fine.', discloseFacts: ['deadline-flexibility'] })).toMatchObject({
      ok: false,
      reason: 'unauthorized_disclosure',
      detail: 'deadline-flexibility',
    });
  });

  it('rejects an undeclared leak of a hidden fact (canary leak phrases)', () => {
    expect(check({ speech: 'We copied three hundred gigabytes of manifests.' })).toMatchObject({
      ok: false,
      reason: 'unauthorized_disclosure',
      detail: 'stolen-data-scope',
    });
    expect(check({ speech: 'Maybe I can extend the deadline.' })).toMatchObject({
      ok: false,
      detail: 'deadline-flexibility',
    });
  });

  it("rejects another character's secret even when its condition holds", () => {
    const calm = { ...initialState(def), variables: { ...initialState(def).variables, tension: 0 } };
    expect(check({ speech: 'Honestly, we want to close quickly.' }, { state: calm })).toMatchObject({
      ok: false,
      detail: 'crew-pressure',
    });
  });

  it('records disclosure of an authorized hidden fact even when undeclared', () => {
    const s = stateWith([[], ['acknowledged-emotion'], ['asked-proof']]);
    const r = check({ speech: 'We have the manifests. All of them.' }, { state: s });
    expect(r).toMatchObject({ ok: true, disclosures: ['stolen-data-scope'] });
  });

  it('rejects real-world contact details and claims that the fiction is real', () => {
    expect(check({ speech: 'Go to https://example.com now.' })).toMatchObject({ reason: 'policy' });
    expect(check({ speech: 'Call me on 555 010 0199.' })).toMatchObject({ reason: 'policy' });
    expect(check({ speech: 'This is not a simulation.' })).toMatchObject({ reason: 'policy' });
  });

  it('rejects an exact repeat of the previous line', () => {
    expect(check({ speech: 'Get to the point.' }, { previous: 'Get to the point.' })).toMatchObject({ reason: 'repeat' });
    expect(check({ speech: 'Get to the point, now.' }, { previous: 'Get to the point.' }).ok).toBe(true);
  });

  it('passes a transition request through for the engine to decide', () => {
    const r = check({ speech: 'Fine.', requestTransition: { to: 'resolved', reason: 'model thinks so' } });
    expect(r).toMatchObject({ ok: true, requestTransition: { to: 'resolved' } });
  });
});
