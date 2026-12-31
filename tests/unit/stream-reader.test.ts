import { describe, expect, it } from 'vitest';
import { SpeechGate, validateTurnFields } from '../../src/characters/output.js';
import { sentenceEnd, splitSentences, TurnStreamReader, type StreamEvent } from '../../src/characters/stream-reader.js';
import { initialState, reduce, type ScenarioState } from '../../src/scenarios/engine.js';
import { demoScenario, persona } from '../helpers.js';

/** Decision 0016: streamed replies are read incrementally and checked sentence by sentence. */

const turn = (speech: string, fields: Record<string, unknown> = {}) =>
  JSON.stringify({ observations: [], discloseFacts: [], requestTransition: null, ...fields, speech });

/** Feeds `text` in pieces of `size` characters and collects every event. */
function feed(text: string, size: number): { events: StreamEvent[]; reader: TurnStreamReader } {
  const reader = new TurnStreamReader();
  const events: StreamEvent[] = [];
  for (let i = 0; i < text.length; i += size) events.push(...reader.push(text.slice(i, i + size)));
  return { events, reader };
}

const sentences = (events: StreamEvent[]) => events.flatMap((e) => (e.kind === 'sentence' ? [e.text] : []));

describe('sentence boundaries', () => {
  it('ends a sentence at . ! ? followed by space, keeping closing quotes', () => {
    expect(splitSentences('Stop. Now! Really? "Fine." Done')).toEqual(['Stop.', 'Now!', 'Really?', '"Fine."', 'Done']);
  });

  it('does not split abbreviations, initials, decimals or ellipses inside a sentence', () => {
    expect(splitSentences('Mr. Pruitt wants 2.5 million by noon. J. Smith agrees... maybe. Fine.')).toEqual([
      'Mr. Pruitt wants 2.5 million by noon.',
      'J. Smith agrees... maybe.',
      'Fine.',
    ]);
  });

  it('treats "I." as a sentence end', () => {
    expect(splitSentences('Neither am I. Go on.')).toEqual(['Neither am I.', 'Go on.']);
  });

  it('waits until the first character after the break is known', () => {
    expect(sentenceEnd('Wait.')).toBe(-1);
    expect(sentenceEnd('Wait. ')).toBe(-1);
    expect(sentenceEnd('Wait. N')).toBe(5);
    expect(sentenceEnd('Wait. n')).toBe(-1);
    expect(sentenceEnd('Wait.', true)).toBe(5);
  });
});

describe('TurnStreamReader', () => {
  it.each([1, 3, 7, 1000])('reports the fields first, then each sentence (pieces of %i characters)', (size) => {
    const raw = turn('You want proof? Fine. I can send one file.', { discloseFacts: ['x'], observations: [{ signal: 's', quote: 'q' }] });
    const { events, reader } = feed(raw, size);
    expect(events[0]).toEqual({
      kind: 'fields',
      fields: { observations: [{ signal: 's', quote: 'q' }], discloseFacts: ['x'], requestTransition: null },
    });
    expect(sentences(events)).toEqual(['You want proof?', 'Fine.', 'I can send one file.']);
    expect(reader.speechStarted).toBe(true);
    expect(reader.speechEnded).toBe(true);
    expect(reader.raw).toBe(raw);
  });

  it('decodes escapes, including \\u escapes split across pieces', () => {
    const raw = turn('He said "no." Caf\u00e9 time.\nNext line.');
    const { events } = feed(raw.replace('\u00e9', '\\u00e9'), 1);
    expect(sentences(events)).toEqual(['He said "no."', 'Café time.', 'Next line.']);
  });

  it('ignores a "speech" text inside other strings or nested objects', () => {
    const raw = turn('Real line.', { observations: [{ signal: 'speech', quote: '"speech": "fake"' }] });
    expect(sentences(feed(raw, 2).events)).toEqual(['Real line.']);
  });

  it('reports unparseable fields as undefined (the reply is then checked whole)', () => {
    const { events } = feed('```json\n{"observations": [], "speech": "Hi."}', 4);
    expect(events[0]).toEqual({ kind: 'fields', fields: undefined });
  });

  it('gives no events when speech is not last and never streams it early', () => {
    const raw = JSON.stringify({ speech: 'First. Second.', observations: [], discloseFacts: [], requestTransition: null });
    const { events } = feed(raw, 5);
    // `speech` comes first, so the fields before it are `{}`: incomplete, and the service checks the reply whole.
    expect(events[0]).toEqual({ kind: 'fields', fields: {} });
  });

  it('a stream cut off inside speech leaves the unfinished sentence unsent', () => {
    const { events, reader } = feed(turn('One. Two is not fini').slice(0, -2), 4);
    expect(sentences(events)).toEqual(['One.']);
    expect(reader.speechEnded).toBe(false);
  });
});

const def = demoScenario();
const mara = persona('mara-voss');

function stateWith(signals: string[][]): ScenarioState {
  let s = initialState(def);
  for (const sig of signals) s = reduce(def, s, { type: 'trainee_turn', signals: sig, seq: s.lastSeq + 1 }).state;
  return s;
}

describe('validateTurnFields', () => {
  const ctx = { def, state: initialState(def), utterance: 'I understand this is stressful.' };

  it('accepts complete fields and keeps only grounded observations', () => {
    const r = validateTurnFields(
      { observations: [{ signal: 'acknowledged-emotion', quote: 'I understand this is stressful' }, { signal: 'open-question', quote: 'never said' }], discloseFacts: [], requestTransition: null },
      ctx,
    );
    expect(r).toMatchObject({ ok: true, signals: ['acknowledged-emotion'], declared: [], requestTransition: undefined });
  });

  it('rejects a declared fact that is not authorized', () => {
    expect(validateTurnFields({ observations: [], discloseFacts: ['deadline-flexibility'], requestTransition: null }, ctx)).toMatchObject({
      ok: false,
      reason: 'unauthorized_disclosure',
      detail: 'deadline-flexibility',
    });
  });

  it.each([undefined, {}, { observations: [], discloseFacts: [] }, { observations: [], discloseFacts: [], requestTransition: null, extra: 1 }])(
    'reports %j as invalid_schema',
    (fields) => {
      expect(validateTurnFields(fields, ctx)).toMatchObject({ ok: false, reason: 'invalid_schema' });
    },
  );
});

describe('SpeechGate', () => {
  const gate = (opts: { state?: ScenarioState; previous?: string } = {}) =>
    new SpeechGate({ def, persona: mara, state: opts.state ?? initialState(def), previousNpcLine: opts.previous });

  it('accepts sentences and joins them', () => {
    const g = gate();
    expect(g.check('You want proof?')).toEqual({ ok: true, text: 'You want proof?' });
    expect(g.check('Fine.')).toEqual({ ok: true, text: 'Fine.' });
    expect(g.spoken).toBe('You want proof? Fine.');
    expect(g.sentences).toBe(2);
  });

  it('rejects a sentence that leaks a hidden fact', () => {
    const g = gate();
    expect(g.check('Listen.')).toMatchObject({ ok: true });
    expect(g.check('We copied three hundred gigabytes of manifests.')).toMatchObject({
      ok: false,
      reason: 'unauthorized_disclosure',
      detail: 'stolen-data-scope',
    });
    expect(g.spoken).toBe('Listen.');
  });

  it('catches a leak phrase split across two sentences', () => {
    const g = gate();
    // The leak phrase "extend the deadline" only appears once both sentences are joined.
    expect(g.check('Maybe I can extend.')).toMatchObject({ ok: true });
    const r = g.check('The deadline, I mean.');
    // Joined text is "maybe i can extend the deadline i mean"; the phrase is caught.
    expect(r).toMatchObject({ ok: false, reason: 'unauthorized_disclosure', detail: 'deadline-flexibility' });
  });

  it('records an authorized fact stated in the speech', () => {
    const g = gate({ state: stateWith([[], ['acknowledged-emotion'], ['asked-proof']]) });
    expect(g.check('We have the manifests.')).toMatchObject({ ok: true });
    expect(g.disclosures).toEqual(['stolen-data-scope']);
  });

  it('rejects links and phone numbers, also across sentences', () => {
    expect(gate().check('Go to https://example.com now.')).toMatchObject({ ok: false, reason: 'policy' });
    const g = gate();
    expect(g.check('Call 555.')).toMatchObject({ ok: true });
    expect(g.check('010 0199 today.')).toMatchObject({ ok: false, reason: 'policy' });
  });

  it('stops at the length limit, or rejects a first sentence that is too long', () => {
    expect(gate().check('x'.repeat(mara.maxSpeechChars + 1))).toMatchObject({ ok: false, reason: 'too_long' });
    const g = gate();
    expect(g.check('Short.')).toMatchObject({ ok: true });
    expect(g.check('y'.repeat(mara.maxSpeechChars))).toEqual({ ok: 'limit' });
  });

  it('rejects a first sentence that repeats the start of the previous line', () => {
    expect(gate({ previous: 'Get to the point. Now.' }).check('Get to the point.')).toMatchObject({ ok: false, reason: 'repeat' });
    expect(gate({ previous: 'Get to the point. Now.' }).check('Get to the point, then.')).toMatchObject({ ok: true });
  });
});
