import { afterEach, describe, expect, it } from 'vitest';
import { testCallSid, waitFor } from '../helpers.js';
import { closed, connect, Inbox, postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

/** Decision 0016: a full call through the real app and WebSocket with DIALOGUE_STREAMING on. */

let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const CALLER = '+12065550111';

async function hangUp(ws: Inbox): Promise<void> {
  const gone = closed(ws.ws);
  ws.ws.close(1000);
  await gone;
}

async function startCall(h: Harness): Promise<Inbox> {
  await postSigned(h, '/voice', voiceBody(testCallSid(1), CALLER));
  const ws = new Inbox(await connect(h));
  ws.send({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) });
  await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
  ws.send({ type: 'dtmf', digit: '1' });
  await ws.next(); // consent answer
  return ws;
}

describe('streamed replies over the WebSocket (decision 0016)', () => {
  it('speaks the reply sentence by sentence and stores the whole line in the consented transcript', async () => {
    const h = await startHarness({ DIALOGUE_STREAMING: 'true' });
    current = h;
    const ws = await startCall(h);
    h.model.streamReply({ speech: 'You called. Good. Talk money.' }, 3);
    ws.send({ type: 'prompt', voicePrompt: 'Hello, this is the incident lead.', last: true });
    expect(await ws.next()).toEqual({ type: 'text', token: 'You called.', last: false });
    expect(await ws.next()).toEqual({ type: 'text', token: ' Good.', last: false });
    expect(await ws.next()).toEqual({ type: 'text', token: ' Talk money.', last: false });
    expect(await ws.next()).toEqual({ type: 'text', token: '', last: true });
    const session = await h.repo.findByCallSid(TENANT, testCallSid(1));
    const turns = await h.built.store.listTranscript(TENANT, session?.id ?? '');
    expect(turns.map((t) => t.text)).toContain('You called. Good. Talk money.');
    await hangUp(ws);
  });

  it('an interrupt over the socket stops a reply that is still being written', async () => {
    const h = await startHarness({ DIALOGUE_STREAMING: 'true' });
    current = h;
    const ws = await startCall(h);
    const text = JSON.stringify({ observations: [], discloseFacts: [], requestTransition: null, speech: 'First part. Still writing' });
    h.model.enqueueStream({ pieces: [text.slice(0, -8)], then: 'hang' });
    ws.send({ type: 'prompt', voicePrompt: 'Hello.', last: true });
    expect(await ws.next()).toEqual({ type: 'text', token: 'First part.', last: false });
    ws.send({ type: 'interrupt', utteranceUntilInterrupt: 'First', durationUntilInterruptMs: 200 });
    expect(await ws.next()).toEqual({ type: 'text', token: '', last: true });
    expect(h.model.aborted[0]).toBe(true);
    await hangUp(ws);
  });

  it('with streaming off (the default) the reply is one message, as before', async () => {
    const h = await startHarness();
    current = h;
    const ws = await startCall(h);
    h.model.reply({ speech: 'You called. Good.' });
    expect(await ws.say('Hello.')).toEqual({ type: 'text', token: 'You called. Good.', last: true });
    expect(h.model.streamInputs).toHaveLength(0);
    await hangUp(ws);
  });
});
