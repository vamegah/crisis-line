import { describe, expect, it } from 'vitest';
import { ConversationMemory } from '../../src/memory/conversation.js';
import { DialogueService, MODEL_UNAVAILABLE_MESSAGE } from '../../src/simulation/dialogue-service.js';
import { ScenarioService } from '../../src/simulation/scenario-service.js';
import { SessionService } from '../../src/simulation/session-service.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import {
  DEMO_SCENARIO,
  FakeClock,
  FakeDialogueModel,
  FakeTimers,
  HANG,
  LogSink,
  makeLogger,
  makePersonas,
  makeRegistry,
  persona,
  sequentialIds,
  testCallSid,
} from '../helpers.js';

const T = { tenantId: 'tenant-a' };

async function setup(opts: { timeoutMs?: number; maxFailures?: number } = {}) {
  const repo = new InMemorySessionRepository();
  const logger = makeLogger(new LogSink());
  const clock = new FakeClock();
  const sessions = new SessionService({
    repo,
    clock,
    newId: sequentialIds(),
    timers: new FakeTimers(),
    logger,
    reconnectGraceMs: 1000,
    defaultScenario: DEMO_SCENARIO,
  });
  const scenarios = new ScenarioService({ registry: makeRegistry(), events: repo, clock, logger });
  const model = new FakeDialogueModel();
  const memory = new ConversationMemory();
  const dialogue = new DialogueService({
    scenarios,
    personas: makePersonas(),
    model,
    memory,
    logger,
    modelTimeoutMs: opts.timeoutMs ?? 1000,
    maxConsecutiveFailures: opts.maxFailures ?? 3,
  });
  const session = await sessions.registerCall(T, testCallSid(1));
  const turn = (text: string) => dialogue.handleTurn(T, session, text);
  const state = async () => (await scenarios.load(T, session)).state;
  return { dialogue, model, memory, session, turn, state, repo };
}

const mara = persona('mara-voss');

describe('DialogueService (P3.3 to P3.8)', () => {
  it('turns validated observations into scenario signals (AC5.8, dialogue responds to input)', async () => {
    const { turn, model, state } = await setup();
    model.reply({ speech: 'Talk.' });
    await turn('Hello.');
    model.reply({
      speech: 'You sound like you mean that.',
      observations: [{ signal: 'acknowledged-emotion', quote: 'this must be frustrating' }],
    });
    const r = await turn('I know this must be frustrating for you.');
    expect(r).toEqual({ speech: 'You sound like you mean that.', kind: 'npc' });
    const s = await state();
    expect(s.stage).toBe('rapport-building');
    expect(s.variables.trust).toBe(3);
  });

  it('an invented observation does not change the scenario', async () => {
    const { turn, model, state } = await setup();
    model.reply({ speech: 'Fine.', observations: [{ signal: 'acknowledged-emotion', quote: 'I feel your pain' }] });
    await turn('Give me the files now.');
    expect((await state()).variables.trust).toBe(2);
  });

  it('a model leak is replaced by a fallback line and nothing is disclosed (AC4.3)', async () => {
    const { turn, model, state } = await setup();
    model.reply({ speech: 'We took three hundred gigabytes of HR records.', discloseFacts: ['stolen-data-scope'] });
    const r = await turn('What did you take?');
    expect(r.kind).toBe('fallback');
    expect(mara.fallbackLines).toContain(r.speech);
    expect((await state()).disclosedFacts).toEqual([]);
    // The turn is still counted.
    expect((await state()).traineeTurns).toBe(1);
  });

  it('an authorized disclosure is recorded by the engine', async () => {
    const { turn, model, state } = await setup();
    model.reply({ speech: 'Talk.' });
    await turn('Hello.');
    model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'I hear you' }] });
    await turn('I hear you.');
    model.reply({ speech: 'Proof? Fine.', observations: [{ signal: 'asked-proof', quote: 'prove you have our data' }] });
    await turn('Can you prove you have our data?');
    model.reply({ speech: 'We copied your manifests and HR records.', discloseFacts: ['stolen-data-scope'] });
    await turn('So what exactly do you have?');
    expect((await state()).disclosedFacts).toEqual(['stolen-data-scope']);
  });

  it('a model transition request the engine rejects changes nothing', async () => {
    const { turn, model, state } = await setup();
    model.reply({ speech: 'Deal.', requestTransition: { to: 'resolved', reason: 'model decided' } });
    await turn('Hello.');
    const s = await state();
    expect(s.stage).toBe('initial-contact');
    expect(s.outcome).toBeNull();
  });

  it('falls back on model errors and timeouts, then ends after repeated failures (AC5.4)', async () => {
    const { turn, model } = await setup({ timeoutMs: 50, maxFailures: 3 });
    model.enqueue(new Error('provider down'), HANG);
    const a = await turn('Hello?');
    const b = await turn('Hello??');
    expect([a.kind, b.kind]).toEqual(['fallback', 'fallback']);
    expect(a.speech).not.toBe(b.speech);
    model.enqueue('garbage');
    const c = await turn('Anyone?');
    expect(c).toEqual({ speech: MODEL_UNAVAILABLE_MESSAGE, kind: 'unavailable', endReason: 'model_unavailable' });
  });

  it('a successful turn resets the failure count', async () => {
    const { turn, model } = await setup({ maxFailures: 2 });
    model.enqueue('bad');
    expect((await turn('one')).kind).toBe('fallback');
    model.reply({ speech: 'Fine.' });
    expect((await turn('two')).kind).toBe('npc');
    model.enqueue('bad');
    expect((await turn('three')).kind).toBe('fallback');
  });

  it('repeats the last line for repeat and slow-down requests without a model call or state change', async () => {
    const { turn, model, state } = await setup();
    model.reply({ speech: 'Two million. Forty-eight hours.' });
    await turn('What do you want?');
    const before = await state();
    const calls = model.inputs.length;
    expect(await turn('Can you repeat that?')).toEqual({ speech: 'Two million. Forty-eight hours.', kind: 'repeat' });
    expect(await turn('Slow down please')).toEqual({ speech: 'Two million. Forty-eight hours.', kind: 'repeat' });
    expect(model.inputs.length).toBe(calls);
    expect(await state()).toEqual(before);
  });

  it('gives the model the earlier turns for repeated questions and contradiction checks (AC5.8)', async () => {
    const { turn, model } = await setup();
    model.reply({ speech: 'Two million.' });
    await turn('How much?');
    await turn('How much again, exactly?');
    expect(model.inputs[1]?.messages).toEqual([
      { role: 'user', content: 'How much?' },
      { role: 'assistant', content: 'Two million.' },
      { role: 'user', content: 'How much again, exactly?' },
    ]);
  });

  it('adds the persona closing line and ends when the scenario reaches an outcome', async () => {
    const { turn, model } = await setup();
    model.reply({ speech: 'Talk.' });
    await turn('Hello.');
    model.reply({ speech: 'Careful.', observations: [{ signal: 'threatened-or-insulted', quote: 'you are a criminal' }] });
    await turn('You are a criminal.');
    model.reply({ speech: 'Enough.', observations: [{ signal: 'threatened-or-insulted', quote: 'you are scum' }] });
    const r = await turn('You are scum.');
    expect(r).toEqual({ speech: `Enough. ${mara.closingLines.failure}`, kind: 'closing', endReason: 'scenario_completed' });
  });

  it('uses the silence lines of the active persona', async () => {
    const { dialogue, session } = await setup();
    expect(await dialogue.silenceLine(T, session, 0)).toBe(mara.silenceLines[0]);
    expect(await dialogue.silenceLine(T, session, 1)).toBe(mara.silenceLines[1]);
  });
});
