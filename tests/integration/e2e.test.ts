import { afterEach, describe, expect, it } from 'vitest';
import { addToCohort, createCohort, createUser, type AdminContext } from '../../src/admin/commands.js';
import { STOP_MESSAGE } from '../../src/safety/notices.js';
import { FICTIONAL_CALLER, persona, sequentialIds, testCallSid, waitFor } from '../helpers.js';
import { closed, connect, Inbox, postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

/**
 * P8.1: one scripted call through every layer with fakes only: signed webhook, consent,
 * character turns, handoff through <Connect action>, a stop phrase, automatic scoring, and a
 * trainer reading the session through the dashboard API.
 */
let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

describe('end-to-end call with fakes (P8.1, R1 to R9)', () => {
  it('runs a full call from webhook to dashboard', async () => {
    const h = await startHarness({ HANDOFF_END_DELAY_MS: '20', SAFETY_END_DELAY_MS: '20' });
    current = h;
    const callSid = testCallSid(1);

    // 1. Webhook: TwiML with the notice, consent question and DTMF.
    const voice = await postSigned(h, '/voice', voiceBody(callSid, FICTIONAL_CALLER));
    expect(voice.body).toContain('dtmfDetection="true"');
    const session = await h.repo.findByCallSid(TENANT, callSid);
    if (!session?.traineeId) throw new Error('expected a linked trainee');

    // 2. Mara's Relay session: consent, two turns, then a handoff request.
    const ws1 = new Inbox(await connect(h));
    ws1.send({ type: 'setup', sessionId: 'VX1', callSid });
    await waitFor(async () => (await h.repo.findById(TENANT, session.id))?.status === 'ACTIVE');
    ws1.send({ type: 'dtmf', digit: '1' });
    expect((await ws1.next()).token).toMatch(/transcript will be saved/);
    h.model.reply({ speech: 'Talk.' });
    expect((await ws1.say('Hello, this is the incident lead.')).token).toBe('Talk.');
    h.model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'it sounds like you are under pressure' }] });
    expect((await ws1.say('It sounds like you are under pressure.')).token).toBe('Go on.');
    expect((await ws1.say('Can I speak to your boss?')).token).toBe(persona('mara-voss').handoff.bridgeLine);
    const end = await ws1.next();
    expect(end.type).toBe('end');
    const gone = closed(ws1.ws);
    ws1.ws.close(1000);
    await gone;

    // 3. Twilio calls the action URL; the next TwiML connects Dale.
    const action = await postSigned(h, '/voice/action', {
      AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
      CallSid: callSid,
      CallStatus: 'in-progress',
      SessionId: 'VX1',
      SessionStatus: 'ended',
      HandoffData: String(end.handoffData),
    });
    expect(action.body).toContain(persona('dale-pruitt').handoff.greeting);

    // 4. Dale's Relay session: one turn, then the trainee stops the simulation.
    const ws2 = new Inbox(await connect(h));
    ws2.send({ type: 'setup', sessionId: 'VX2', callSid });
    await waitFor(async () => (await h.repo.findById(TENANT, session.id))?.status === 'ACTIVE');
    h.model.reply({ speech: 'Talk fast, friend.' });
    expect((await ws2.say('What would it take to get more time?')).token).toBe('Talk fast, friend.');
    expect((await ws2.say('End the simulation.')).token).toBe(STOP_MESSAGE);
    expect(await ws2.next()).toEqual({ type: 'end' });
    const done = closed(ws2.ws);
    ws2.ws.close(1000);
    await done;

    // 5. Automatic score.
    await waitFor(async () => (await h.repo.listScores(TENANT, session.id)).length === 1);
    expect((await h.repo.findById(TENANT, session.id))?.status).toBe('STOPPED_BY_TRAINEE');

    // 6. A trainer in the trainee's cohort reads the session through the API.
    const a: AdminContext = { store: h.repo, tenant: TENANT, now: () => new Date(), newId: sequentialIds('e2e') };
    const trainer = await createUser(a, { role: 'trainer', label: 'trainer-1', days: 1 });
    const cohort = await createCohort(a, 'Incident team');
    await addToCohort(a, { cohortId: cohort.id, trainerUserId: trainer.user.id });
    await addToCohort(a, { cohortId: cohort.id, traineeId: session.traineeId });
    const res = await h.built.app.inject({ method: 'GET', url: `/api/sessions/${session.id}`, headers: { authorization: `Bearer ${trainer.token}` } });
    const view = res.json<{
      label: string;
      scenario: { version: string };
      handoffs: { kind: string }[];
      transcript: { turns: { turnId: string; characterId?: string }[] };
      scores: { status: string }[];
      feedback: { moments: { turnId: string; text?: string }[] };
    }>();
    expect(res.statusCode).toBe(200);
    expect(view.label).toBe('SIMULATION');
    expect(view.scenario.version).toBe('1.0.0');
    expect(view.handoffs.map((x) => x.kind)).toEqual(['handoff_authorized', 'handoff_completed']);
    const turns = view.transcript.turns.map((t) => `${t.turnId}:${t.characterId ?? 'trainee'}`);
    expect(turns).toContain(`G8:dale-pruitt`);
    expect(turns.at(-1)).toBe('N10:dale-pruitt');
    expect(view.scores[0]?.status).toBe('scored');
    expect(view.feedback.moments.some((m) => m.text !== undefined)).toBe(true);

    // 7. Latency was measured for every caller turn that produced a reply.
    const snap = h.metrics.snapshot();
    // Five spoken turns (the consent answer was a key press, not a prompt).
    expect(snap.turnLatencyMs.all.count).toBe(5);
    expect(Object.keys(snap.turnLatencyMs.byKind)).toEqual(['handoff', 'npc', 'safety']);
    expect(snap.turnLatencyMs.byKind.npc?.count).toBe(3);
    // G3: per character. Mara answered two turns and spoke the bridge line; Dale answered one.
    expect(Object.fromEntries(Object.entries(snap.turnLatencyMs.byCharacter).map(([k, v]) => [k, v.count]))).toEqual({
      'dale-pruitt': 1,
      'mara-voss': 3,
    });
    expect(snap.counters.sessions_ended).toBe(1);
  });
});
