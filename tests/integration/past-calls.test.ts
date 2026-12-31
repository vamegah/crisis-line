import { afterEach, describe, expect, it } from 'vitest';
import { PAST_CALL_MEMORY_NOTICE } from '../../src/safety/notices.js';
import { testCallSid, waitFor } from '../helpers.js';
import { closed, connect, Inbox, postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

/** Task M1, decision 0017: a second call from the same trainee, through the real app. */

let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const CALLER = '+12065550121';
const OTHER_CALLER = '+12065550122';

/** One consented call with a couple of turns, hung up normally. Returns the webhook TwiML. */
async function practiceCall(h: Harness, n: number, from: string, lines: string[]): Promise<string> {
  const res = await postSigned(h, '/voice', voiceBody(testCallSid(n), from));
  const ws = new Inbox(await connect(h));
  ws.send({ type: 'setup', sessionId: `VX${String(n)}`, callSid: testCallSid(n) });
  await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(n)))?.status === 'ACTIVE');
  ws.send({ type: 'dtmf', digit: '1' });
  await ws.next();
  for (const line of lines) await ws.say(line);
  const gone = closed(ws.ws);
  ws.ws.close(1000);
  await gone;
  await waitFor(async () => {
    const s = await h.repo.findByCallSid(TENANT, testCallSid(n));
    return s !== undefined && (await h.repo.listScores(TENANT, s.id)).length === 1;
  });
  return res.body;
}

const lastSystemPrompt = (h: Harness) => h.model.inputs.at(-1)?.system ?? '';

describe('past-call memory (decision 0017)', () => {
  it('with PAST_CALL_MEMORY on, the notice says so and the second call knows how the first went', async () => {
    const h = await startHarness({ PAST_CALL_MEMORY: 'true' });
    current = h;
    const firstTwiml = await practiceCall(h, 1, CALLER, ['Hello, my codename is Bluebird.', 'I hear you, this must be stressful.']);
    expect(firstTwiml).toContain(PAST_CALL_MEMORY_NOTICE);
    expect(lastSystemPrompt(h)).not.toContain('EARLIER PRACTICE CALLS');

    await practiceCall(h, 2, CALLER, ['Hello again.']);
    const prompt = lastSystemPrompt(h);
    expect(prompt).toContain('EARLIER PRACTICE CALLS FROM THIS CALLER');
    expect(prompt).toContain('- Earlier calls: 1.');
    // The first call was consented and scored, so its rubric results are there.
    expect(prompt).toMatch(/- Most recent: [^\n]+\. They (did well at|did not manage): /);
    // Facts about how the call went, never its words.
    expect(JSON.stringify(h.model.inputs.at(-1))).not.toContain('Bluebird');
    expect(h.sink.text).toContain('past-call memory loaded');
    expect(h.sink.text).not.toContain('EARLIER PRACTICE CALLS');
  });

  it('the notice spoken before a PIN step also says so', async () => {
    const h = await startHarness({ PAST_CALL_MEMORY: 'true', PIN_ENTRY_ENABLED: 'true' });
    current = h;
    const res = await postSigned(h, '/voice', voiceBody(testCallSid(1), CALLER));
    expect(res.body).toContain('<Gather');
    expect(res.body).toContain(PAST_CALL_MEMORY_NOTICE);
  });

  it('another caller has no memory of the first caller', async () => {
    const h = await startHarness({ PAST_CALL_MEMORY: 'true' });
    current = h;
    await practiceCall(h, 1, CALLER, ['Hello.']);
    await practiceCall(h, 2, OTHER_CALLER, ['Hello.']);
    expect(lastSystemPrompt(h)).not.toContain('EARLIER PRACTICE CALLS');
  });

  it('off by default: no notice sentence and no memory', async () => {
    const h = await startHarness();
    current = h;
    const twiml = await practiceCall(h, 1, CALLER, ['Hello.']);
    await practiceCall(h, 2, CALLER, ['Hello again.']);
    expect(twiml).not.toContain(PAST_CALL_MEMORY_NOTICE);
    expect(lastSystemPrompt(h)).not.toContain('EARLIER PRACTICE CALLS');
  });
});
