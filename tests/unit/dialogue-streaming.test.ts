import { describe, expect, it } from 'vitest';
import { makeStack, persona, testCallSid } from '../helpers.js';

/**
 * Decision 0016: streamed replies. Each sentence reaches the caller only after its checks; the
 * fields before `speech` are checked before any sentence; the scenario records what was spoken.
 */

const T = { tenantId: 'tenant-a' };
const mara = persona('mara-voss');

async function setup(opts: { streaming?: boolean; timeoutMs?: number; turnMaxMs?: number } = {}) {
  const stack = makeStack({ streaming: opts.streaming ?? true, modelTimeoutMs: opts.timeoutMs ?? 1000, modelTurnMaxMs: opts.turnMaxMs ?? 15_000 });
  const session = await stack.sessions.registerCall(T, testCallSid(1));
  const sent: string[] = [];
  const turn = (text: string, signal: AbortSignal = new AbortController().signal) =>
    stack.dialogue.streamTurn(T, session, text, { sentence: (s) => sent.push(s) }, signal);
  const state = async () => (await stack.scenarios.load(T, session)).state;
  return { ...stack, session, sent, turn, state };
}

/** Leads Mara to the point where the stolen-data scope may be disclosed. */
async function authorizeDataScope(h: Awaited<ReturnType<typeof setup>>) {
  h.model.streamReply({ speech: 'Talk.' });
  await h.turn('Hello.');
  h.model.streamReply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'I hear you' }] });
  await h.turn('I hear you.');
  h.model.streamReply({ speech: 'Proof? Fine.', observations: [{ signal: 'asked-proof', quote: 'prove you have our data' }] });
  await h.turn('Can you prove you have our data?');
  h.sent.length = 0;
}

describe('streamed replies (decision 0016)', () => {
  it('sends each sentence as it completes and records the whole line', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'You sound like you mean that. Keep going.', observations: [{ signal: 'acknowledged-emotion', quote: 'this must be frustrating' }] }, 3);
    const r = await h.turn('I know this must be frustrating for you.');
    expect(h.sent).toEqual(['You sound like you mean that.', 'Keep going.']);
    expect(r).toEqual({ speech: 'You sound like you mean that. Keep going.', kind: 'npc', streamed: { tail: '', stopped: undefined } });
    expect(h.memory.lastNpcLine(h.session.id)).toBe('You sound like you mean that. Keep going.');
    expect((await h.state()).variables.trust).toBe(3);
    // The prompt asks for speech last, and generate() was not used.
    expect(h.model.streamInputs[0]?.system).toContain('"requestTransition": {"to": stage id, "reason": string} or null, "speech": string}');
    expect(h.model.inputs).toHaveLength(0);
  });

  it('does not stream when DIALOGUE_STREAMING is off, even if the model can', async () => {
    const h = await setup({ streaming: false });
    h.model.reply({ speech: 'Talk.' });
    const r = await h.turn('Hello.');
    expect(r).toEqual({ speech: 'Talk.', kind: 'npc' });
    expect(h.sent).toEqual([]);
    expect(h.model.streamInputs).toHaveLength(0);
    expect(h.model.inputs[0]?.system).toContain('{"speech": string, "observations"');
  });

  it('a declared unauthorized fact in the fields: nothing is spoken, fallback line instead', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'Fine.', discloseFacts: ['deadline-flexibility'] });
    const r = await h.turn('Can you give us more time?');
    expect(h.sent).toEqual([]);
    expect(r.kind).toBe('fallback');
    expect(mara.fallbackLines).toContain(r.speech);
    expect(h.model.aborted[0]).toBe(true);
  });

  it('a leak in the first sentence: nothing is spoken, fallback line, nothing disclosed', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'We copied three hundred gigabytes of manifests. Pay up.' });
    const r = await h.turn('What did you take?');
    expect(h.sent).toEqual([]);
    expect(r.kind).toBe('fallback');
    expect((await h.state()).disclosedFacts).toEqual([]);
  });

  it('a leak in a later sentence: the reply stops before it and only the spoken part counts', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'Listen carefully. We copied three hundred gigabytes of manifests. Pay up.' });
    const r = await h.turn('What did you take?');
    expect(h.sent).toEqual(['Listen carefully.']);
    expect(r).toMatchObject({ kind: 'npc', speech: 'Listen carefully.', streamed: { tail: '', stopped: 'unauthorized_disclosure' } });
    expect(h.memory.lastNpcLine(h.session.id)).toBe('Listen carefully.');
    expect((await h.state()).disclosedFacts).toEqual([]);
    expect(h.model.aborted[0]).toBe(true);
    expect(h.sink.text).toContain('streamed reply stopped early');
  });

  it('an authorized declared fact is disclosed only when the reply completes', async () => {
    const complete = await setup();
    await authorizeDataScope(complete);
    complete.model.streamReply({ speech: 'Here is what we hold. Manifests and HR records.', discloseFacts: ['stolen-data-scope'] });
    await complete.turn('So what exactly do you have?');
    expect((await complete.state()).disclosedFacts).toEqual(['stolen-data-scope']);

    const cut = await setup();
    await authorizeDataScope(cut);
    cut.model.streamReply({ speech: 'Here is what we hold. Then more.', discloseFacts: ['stolen-data-scope'] }, 4, new Error('network'));
    const r = await cut.turn('So what exactly do you have?');
    // The stream failed after the first sentence: the declared fact was never said.
    expect(r.streamed?.stopped).toBe('model_error');
    expect((await cut.state()).disclosedFacts).toEqual([]);
  });

  it('an interruption aborts the model and keeps the sentences already spoken', async () => {
    const h = await setup();
    const abort = new AbortController();
    const text = JSON.stringify({ observations: [], discloseFacts: [], requestTransition: null, speech: 'First part. Second part' });
    h.model.enqueueStream({ pieces: [text.slice(0, -12)], then: 'hang' });
    const pending = h.turn('Hello.', abort.signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.sent).toEqual(['First part.']);
    abort.abort();
    const r = await pending;
    expect(r).toMatchObject({ speech: 'First part.', streamed: { stopped: 'interrupted' } });
    expect(h.model.aborted[0]).toBe(true);
  });

  it('no first sentence within MODEL_TIMEOUT_MS: fallback line', async () => {
    const h = await setup({ timeoutMs: 50 });
    h.model.enqueueStream({ pieces: ['{"observations": [], "discloseFacts"'], then: 'hang' });
    const r = await h.turn('Hello.');
    expect(r.kind).toBe('fallback');
    expect(h.sent).toEqual([]);
    expect(h.model.aborted[0]).toBe(true);
  });

  it('a reply still streaming at MODEL_TURN_MAX_MS stops where it is', async () => {
    const h = await setup({ turnMaxMs: 80 });
    const text = JSON.stringify({ observations: [], discloseFacts: [], requestTransition: null, speech: 'One sentence. And then' });
    h.model.enqueueStream({ pieces: [text.slice(0, -5)], then: 'hang' });
    const r = await h.turn('Hello.');
    expect(r).toMatchObject({ speech: 'One sentence.', streamed: { stopped: 'turn_cap' } });
  });

  it('a reply with speech first is not streamed: it is checked whole and returned to send at once', async () => {
    const h = await setup();
    h.model.enqueueStream({ pieces: [JSON.stringify({ speech: 'Whole. Reply.', observations: [], discloseFacts: [], requestTransition: null })] });
    const r = await h.turn('Hello.');
    expect(h.sent).toEqual([]);
    expect(r).toEqual({ speech: 'Whole. Reply.', kind: 'npc' });
  });

  it('a whole reply that fails its check still gets the fallback line', async () => {
    const h = await setup();
    h.model.enqueueStream({ pieces: [JSON.stringify({ speech: 'We copied three hundred gigabytes of manifests.', observations: [], discloseFacts: [], requestTransition: null })] });
    const r = await h.turn('What did you take?');
    expect(r.kind).toBe('fallback');
    expect(h.sent).toEqual([]);
  });

  it('a model error before any sentence: fallback line', async () => {
    const h = await setup();
    h.model.enqueueStream({ pieces: ['{"observations": []'], then: new Error('boom') });
    expect((await h.turn('Hello.')).kind).toBe('fallback');
  });

  it('adds the closing line as the tail when the scenario ends', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'Talk.' });
    await h.turn('Hello.');
    h.model.streamReply({ speech: 'Careful.', observations: [{ signal: 'threatened-or-insulted', quote: 'you are a criminal' }] });
    await h.turn('You are a criminal.');
    h.model.streamReply({ speech: 'Enough.', observations: [{ signal: 'threatened-or-insulted', quote: 'you are scum' }] });
    const r = await h.turn('You are scum.');
    expect(r).toEqual({
      speech: `Enough. ${mara.closingLines.failure}`,
      kind: 'closing',
      endReason: 'scenario_completed',
      streamed: { tail: mara.closingLines.failure, stopped: undefined },
    });
  });

  it('deterministic shortcuts (handoff, repeat request) never stream', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'Talk.' });
    await h.turn('Hello.');
    h.sent.length = 0;
    const r = await h.turn('Can you repeat that?');
    expect(r).toEqual({ speech: 'Talk.', kind: 'repeat' });
    expect(h.sent).toEqual([]);
  });
});
