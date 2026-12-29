import { describe, expect, it } from 'vitest';
import {
  CONSENT_GRANTED_MESSAGE,
  CONSENT_NO_ANSWER_MESSAGE,
  CONSENT_REPEAT_MESSAGE,
  EMERGENCY_MESSAGE,
  STOP_MESSAGE,
} from '../../src/safety/notices.js';
import { RelayConnection, type RelayConnectionDeps, type RelayTransport } from '../../src/simulation/relay-connection.js';
import { makeStack, persona, testCallSid, waitFor } from '../helpers.js';

const T = { tenantId: 'tenant-a' };

class FakeTransport implements RelayTransport {
  readonly sent: Record<string, unknown>[] = [];
  closed: { code: number; reason: string } | undefined;
  send(serialized: string): void {
    this.sent.push(JSON.parse(serialized) as Record<string, unknown>);
  }
  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
}

async function setup(opts: { silenceTimeoutMs?: number; silenceMaxPrompts?: number; consent?: boolean } = {}) {
  const { repo, sink, logger, timers, sessions, scenarios, model, memory, handoffs, dialogue, consent } = makeStack();
  const session = await sessions.registerCall(T, testCallSid(1));
  const transport = new FakeTransport();
  const deps: RelayConnectionDeps = {
    tenant: T,
    sessions,
    dialogue,
    transport,
    logger,
    timers,
    applicationReconnect: true,
    safetyEndDelayMs: 5000,
    silenceTimeoutMs: opts.silenceTimeoutMs ?? 0,
    silenceMaxPrompts: opts.silenceMaxPrompts ?? 2,
    handoffs,
    handoffEndDelayMs: 4000,
    ...(opts.consent === true ? { consent } : {}),
  };
  const conn = new RelayConnection(deps);
  const setupMsg = JSON.stringify({
    type: 'setup',
    sessionId: 'VX1',
    callSid: testCallSid(1),
    customParameters: { correlationId: session.correlationId },
  });
  const prompt = (voicePrompt: string) => JSON.stringify({ type: 'prompt', voicePrompt, last: true });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { repo, sink, sessions, scenarios, session, transport, conn, setupMsg, timers, model, memory, prompt, settle, handoffs, deps };
}

describe('RelayConnection (P1.9, P3.6, AC1.3, AC1.6)', () => {
  it('speaks the validated character reply as one text message marked last', async () => {
    const { conn, transport, setupMsg, prompt, model } = await setup();
    model.reply({ speech: 'You called. Good. Let us talk money.' });
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello, this is the incident lead.'));
    expect(transport.sent).toEqual([{ type: 'text', token: 'You called. Good. Let us talk money.', last: true }]);
  });

  it('ignores partial prompts', async () => {
    const { conn, transport, setupMsg, model } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(JSON.stringify({ type: 'prompt', voicePrompt: 'Hel', last: false }));
    expect(transport.sent).toEqual([]);
    expect(model.inputs).toHaveLength(0);
  });

  it('asks the caller to repeat unintelligible speech without calling the model (AC5.10)', async () => {
    const { conn, transport, setupMsg, prompt, model } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('  ... '));
    expect(persona('mara-voss').clarificationLines).toContain(transport.sent[0]?.token);
    expect(model.inputs).toHaveLength(0);
  });

  it('ignores messages before setup, invalid JSON and unknown types', async () => {
    const { conn, transport, prompt } = await setup();
    await conn.handleRaw(prompt('Hello'));
    await conn.handleRaw('{oops');
    await conn.handleRaw(JSON.stringify({ type: 'mystery' }));
    expect(transport.sent).toEqual([]);
  });

  it('does not log caller speech', async () => {
    const { conn, sink, setupMsg, prompt } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('secret words here'));
    expect(sink.text).not.toContain('secret words here');
  });

  it('closes the connection when setup arrives for an ended session', async () => {
    const { conn, transport, sessions, session, setupMsg } = await setup();
    await sessions.end(T, session.id, 'test');
    await conn.handleRaw(setupMsg);
    expect(transport.closed?.code).toBe(1000);
  });

  it('endSession sends a valid end message and ends the session', async () => {
    const { conn, transport, repo, session, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.endSession('trainee_finished');
    expect(transport.sent.at(-1)).toEqual({ type: 'end' });
    expect((await repo.findById(T, session.id))?.endReason).toBe('trainee_finished');
  });

  it('marks the session disconnected on an abnormal close when reconnect is enabled', async () => {
    const { conn, repo, session, setupMsg } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.onClose(1006);
    expect((await repo.findById(T, session.id))?.status).toBe('DISCONNECTED');
  });

  it('ends the session and clears conversation memory on a normal close', async () => {
    const { conn, repo, session, setupMsg, prompt, memory } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    expect(memory.history(session.id)).toHaveLength(2);
    await conn.onClose(1000);
    expect((await repo.findById(T, session.id))?.status).toBe('ENDED');
    expect(memory.history(session.id)).toHaveLength(0);
  });
});

describe('scenario recording per turn (P2.2, AC3.5)', () => {
  it('records a trainee turn and an npc turn for each caller turn', async () => {
    const { conn, setupMsg, prompt, scenarios, session } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello, who am I speaking with?'));
    const { state } = await scenarios.load(T, session);
    expect(state.traineeTurns).toBe(1);
    expect(state.npcTurns).toBe(1);
    expect(state.stage).toBe('initial-contact');
  });
});

describe('interruption and silence (P3.6, P3.7, AC5.5, AC5.9)', () => {
  it('keeps only the heard part of an interrupted NPC line in memory', async () => {
    const { conn, setupMsg, prompt, model, memory, session } = await setup();
    model.reply({ speech: 'Listen carefully, because I will only say this once.' });
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    await conn.handleRaw(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'Listen carefully', durationUntilInterruptMs: 700 }));
    expect(memory.lastNpcLine(session.id)).toBe('Listen carefully...');
  });

  it('prompts a silent caller with persona lines, then ends the call', async () => {
    const { conn, transport, setupMsg, prompt, timers, settle, repo, session } = await setup({
      silenceTimeoutMs: 1000,
      silenceMaxPrompts: 2,
    });
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    const silence = persona('mara-voss').silenceLines;
    for (const expected of silence) {
      timers.runAll();
      await settle();
      expect(transport.sent.at(-1)?.token).toBe(expected);
    }
    timers.runAll(); // third silence: final message
    await settle();
    expect(transport.sent.at(-1)?.token).toMatch(/stepped away/);
    timers.runAll(); // delayed end
    await settle();
    expect(transport.sent.at(-1)).toEqual({ type: 'end' });
    expect((await repo.findById(T, session.id))?.endReason).toBe('silence_timeout');
  });

  it('any caller speech resets the silence count', async () => {
    const { conn, transport, setupMsg, prompt, timers, settle } = await setup({ silenceTimeoutMs: 1000, silenceMaxPrompts: 1 });
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Hello'));
    timers.runAll();
    await settle();
    await conn.handleRaw(prompt('Sorry, I am here.'));
    timers.runAll();
    await settle();
    // One silence prompt again, not the final message.
    expect(transport.sent.at(-1)?.token).toBe(persona('mara-voss').silenceLines[0]);
  });
});

describe('safety checks in the turn pipeline (P2.8, AC2.2, AC2.3)', () => {
  it('a stop phrase ends the scenario within one turn, without calling the model', async () => {
    const { conn, transport, setupMsg, prompt, repo, session, timers, model, settle } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('Okay, stop simulation please.'));
    expect(transport.sent).toEqual([{ type: 'text', token: STOP_MESSAGE, last: true, interruptible: false }]);
    expect(model.inputs).toHaveLength(0);
    expect((await repo.findById(T, session.id))?.status).toBe('STOPPED_BY_TRAINEE');
    timers.runAll();
    await settle();
    expect(transport.sent.at(-1)).toEqual({ type: 'end' });
  });

  it('an emergency indicator stops the fiction, gives real-world guidance, and never resumes', async () => {
    const { conn, transport, setupMsg, prompt, repo, session, model, scenarios } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt("Wait, this isn't a simulation, someone is hurting me"));
    expect(transport.sent[0]).toEqual({ type: 'text', token: EMERGENCY_MESSAGE, last: true, interruptible: false });
    expect(model.inputs).toHaveLength(0);
    const stopped = await repo.findById(T, session.id);
    expect(stopped?.status).toBe('SAFETY_STOPPED');
    expect(stopped?.endReason).toBe('emergency_indicator');
    expect((await scenarios.load(T, session)).state.traineeTurns).toBe(0);

    await conn.handleRaw(prompt('Hello again?'));
    expect(transport.sent[1]).toEqual({ type: 'text', token: EMERGENCY_MESSAGE, last: true, interruptible: false });
    expect(model.inputs).toHaveLength(0);
  });

  it('cancels the pending end when the socket closes first', async () => {
    const { conn, setupMsg, prompt, timers } = await setup();
    await conn.handleRaw(setupMsg);
    await conn.handleRaw(prompt('end the simulation'));
    expect(timers.pending.size).toBe(1);
    await conn.onClose(1000);
    expect(timers.pending.size).toBe(0);
  });
});

/** Drives the demo call into rapport-building, where the escalate-to-dale handoff is allowed. */
async function toRapport(s: Awaited<ReturnType<typeof setup>>): Promise<void> {
  s.model.reply({ speech: 'Talk.' });
  await s.conn.handleRaw(s.setupMsg);
  await s.conn.handleRaw(s.prompt('Hello.'));
  s.model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'i hear you' }] });
  await s.conn.handleRaw(s.prompt('I hear you.'));
  s.transport.sent.length = 0;
}

describe('character handoff over the relay (P4.2, P4.3, AC6.1, AC6.4)', () => {
  it('speaks the bridge line, then ends the Relay session with handoffData', async () => {
    const s = await setup();
    await toRapport(s);
    const calls = s.model.inputs.length;
    await s.conn.handleRaw(s.prompt('Can I speak to your boss?'));
    expect(s.model.inputs.length).toBe(calls);
    expect(s.transport.sent).toEqual([
      { type: 'text', token: persona('mara-voss').handoff.bridgeLine, last: true, interruptible: false },
    ]);
    expect((await s.repo.findById(T, s.session.id))?.status).toBe('HANDOFF_PENDING');
    expect((await s.scenarios.load(T, s.session)).state.pendingHandoff?.to).toBe('dale-pruitt');

    s.timers.runAll();
    const end = s.transport.sent.at(-1);
    expect(end?.type).toBe('end');
    expect(JSON.parse(String(end?.handoffData))).toEqual({ v: 1, kind: 'handoff', handoffId: 'escalate-to-dale@6' });
    expect(s.handoffs.hasPendingTimer(s.session.id)).toBe(true);
  });

  it('never lets the first character speak again once the handoff started (AC6.4)', async () => {
    const s = await setup();
    await toRapport(s);
    await s.conn.handleRaw(s.prompt('Let me talk to your supervisor.'));
    await s.conn.handleRaw(s.prompt('Hello? Are you still there?'));
    const bridge = persona('mara-voss').handoff.bridgeLine;
    expect(s.transport.sent.map((m) => m.token)).toEqual([bridge, bridge]);
    s.timers.runAll();
    await s.conn.handleRaw(s.prompt('Hello?'));
    expect(s.transport.sent.at(-1)?.type).toBe('end');
  });

  it('an emergency during a handoff still stops the simulation and cancels the handoff end', async () => {
    const s = await setup();
    await toRapport(s);
    await s.conn.handleRaw(s.prompt('I need to speak to your boss.'));
    await s.conn.handleRaw(s.prompt('this is a real emergency'));
    expect(s.transport.sent.at(-1)).toEqual({ type: 'text', token: EMERGENCY_MESSAGE, last: true, interruptible: false });
    expect((await s.repo.findById(T, s.session.id))?.status).toBe('SAFETY_STOPPED');
    s.timers.runAll();
    await s.settle();
    expect(s.transport.sent.at(-1)).toEqual({ type: 'end' });
  });

  it('refuses the request in character before contact is established, and stays connected', async () => {
    const s = await setup();
    await s.conn.handleRaw(s.setupMsg);
    await s.conn.handleRaw(s.prompt('Can I speak to your boss?'));
    expect(persona('mara-voss').handoff.refusalLines).toContain(s.transport.sent[0]?.token);
    expect(s.transport.sent[0]?.interruptible).toBeUndefined();
    expect((await s.repo.findById(T, s.session.id))?.status).toBe('ACTIVE');
  });

  it('keeps conversation memory when the old socket closes during a handoff', async () => {
    const s = await setup();
    await toRapport(s);
    await s.conn.handleRaw(s.prompt('Can I speak to your boss?'));
    s.timers.runAll();
    await s.conn.onClose(1000);
    expect(s.memory.history(s.session.id).length).toBeGreaterThan(0);
    expect((await s.repo.findById(T, s.session.id))?.status).toBe('HANDOFF_PENDING');
  });

  it('arms the handoff timeout if the socket closes before the handoff end is sent', async () => {
    const s = await setup();
    await toRapport(s);
    await s.conn.handleRaw(s.prompt('Can I speak to your boss?'));
    await s.conn.onClose(1006);
    expect(s.handoffs.hasPendingTimer(s.session.id)).toBe(true);
    s.timers.runAll();
    await waitFor(async () => (await s.repo.findById(T, s.session.id))?.status === 'ENDED');
    const ended = await s.repo.findById(T, s.session.id);
    expect(ended?.endReason).toBe('handoff_timeout');
  });
});

describe('transcript consent gate (P5.4, AC2.5)', () => {
  const dtmf = (digit: string) => JSON.stringify({ type: 'dtmf', digit });

  it('treats the first answer as consent, not as a scenario turn', async () => {
    const s = await setup({ consent: true });
    await s.conn.handleRaw(s.setupMsg);
    await s.conn.handleRaw(dtmf('1'));
    expect(s.transport.sent).toEqual([{ type: 'text', token: CONSENT_GRANTED_MESSAGE, last: true }]);
    expect(s.model.inputs).toHaveLength(0);
    expect((await s.scenarios.load(T, s.session)).state.traineeTurns).toBe(0);
    expect((await s.repo.findById(T, s.session.id))?.consentStatus).toBe('granted');

    s.model.reply({ speech: 'Talk.' });
    await s.conn.handleRaw(s.prompt('Hello.'));
    expect(s.transport.sent.at(-1)?.token).toBe('Talk.');
    expect(await s.repo.listTranscript(T, s.session.id)).toHaveLength(2);
  });

  it('asks again once, then continues without saving', async () => {
    const s = await setup({ consent: true });
    await s.conn.handleRaw(s.setupMsg);
    await s.conn.handleRaw(s.prompt('What is this?'));
    await s.conn.handleRaw(dtmf('9'));
    expect(s.transport.sent.map((m) => m.token)).toEqual([CONSENT_REPEAT_MESSAGE, CONSENT_NO_ANSWER_MESSAGE]);
    expect(await s.repo.listConsents(T, s.session.id)).toEqual([expect.objectContaining({ outcome: 'declined', method: 'none' })]);
    await s.conn.handleRaw(s.prompt('Hello.'));
    expect(s.model.inputs).toHaveLength(1);
    expect(await s.repo.listTranscript(T, s.session.id)).toEqual([]);
  });

  it('safety checks still run before the consent answer', async () => {
    const s = await setup({ consent: true });
    await s.conn.handleRaw(s.setupMsg);
    await s.conn.handleRaw(s.prompt('this is a real emergency'));
    expect(s.transport.sent[0]?.token).toBe(EMERGENCY_MESSAGE);
    expect((await s.repo.findById(T, s.session.id))?.consentStatus).toBe('pending');
  });

  it('does not ask again on a reconnect once consent is decided', async () => {
    const s = await setup({ consent: true });
    await s.conn.handleRaw(s.setupMsg);
    await s.conn.handleRaw(s.prompt('I agree'));
    await s.conn.onClose(1006);
    const again = new RelayConnection({ ...s.deps, transport: s.transport });
    await again.handleRaw(JSON.stringify({ type: 'setup', sessionId: 'VX2', callSid: testCallSid(1), connectionType: 'reconnect' }));
    s.model.reply({ speech: 'Back again.' });
    await again.handleRaw(s.prompt('Hello?'));
    expect(s.transport.sent.at(-1)?.token).toBe('Back again.');
  });

  it('without a consent service nothing is asked and nothing is saved', async () => {
    const s = await setup();
    await s.conn.handleRaw(s.setupMsg);
    await s.conn.handleRaw(s.prompt('Hello.'));
    expect(s.model.inputs).toHaveLength(1);
    expect(await s.repo.listTranscript(T, s.session.id)).toEqual([]);
  });
});
