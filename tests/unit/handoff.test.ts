import { describe, expect, it } from 'vitest';
import { buildDialogueInput } from '../../src/characters/prompt.js';
import { HANDOFF_FAILED_MESSAGE } from '../../src/handoffs/controller.js';
import { isHandoffRequest } from '../../src/handoffs/request.js';
import {
  authorizedFacts,
  initialState,
  reduce,
  replay,
  type ReduceResult,
  type ScenarioEvent,
  type ScenarioEventBody,
  type ScenarioState,
} from '../../src/scenarios/engine.js';
import { parseScenario, ScenarioValidationError } from '../../src/scenarios/schema.js';
import { demoScenario, makeStack, persona, testCallSid, waitFor } from '../helpers.js';

const T = { tenantId: 'tenant-a' };
const def = demoScenario();

function run(bodies: ScenarioEventBody[], from: ScenarioState = initialState(def)) {
  let state = from;
  const records: ReduceResult['records'] = [];
  for (const b of bodies) {
    const r = reduce(def, state, { ...b, seq: state.lastSeq + 1 });
    state = r.state;
    records.push(...r.records);
  }
  return { state, records };
}

/** introduction -> initial-contact -> rapport-building. */
const TO_RAPPORT: ScenarioEventBody[] = [
  { type: 'trainee_turn', signals: [] },
  { type: 'trainee_turn', signals: ['acknowledged-emotion'] },
];

describe('handoff rules in the scenario engine (P4.1, AC6.1, AC6.2)', () => {
  it('rejects a handoff before the allowed stages', () => {
    const { state, records } = run([{ type: 'handoff_requested', reason: 'asked' }]);
    expect(records).toContainEqual(expect.objectContaining({ kind: 'handoff_rejected', from: 'mara-voss', reason: 'condition_not_met' }));
    expect(state.pendingHandoff).toBeNull();
  });

  it('authorizes a handoff in an allowed stage and rejects a second one while pending', () => {
    const { state, records } = run([...TO_RAPPORT, { type: 'handoff_requested', reason: 'asked' }, { type: 'handoff_requested', reason: 'again' }]);
    expect(records).toContainEqual(
      expect.objectContaining({ kind: 'handoff_authorized', handoffId: 'escalate-to-dale@3', from: 'mara-voss', to: 'dale-pruitt' }),
    );
    expect(records).toContainEqual(expect.objectContaining({ kind: 'handoff_rejected', reason: 'already_pending' }));
    expect(state.pendingHandoff).toEqual({ handoffId: 'escalate-to-dale@3', from: 'mara-voss', to: 'dale-pruitt' });
    expect(state.activeCharacter).toBe('mara-voss');
  });

  it('completing the handoff changes the active character; the new character has no rule to hand off', () => {
    const { state, records } = run([
      ...TO_RAPPORT,
      { type: 'handoff_requested', reason: 'asked' },
      { type: 'handoff_completed', handoffId: 'escalate-to-dale@3' },
      { type: 'handoff_requested', reason: 'asked again' },
    ]);
    expect(state.activeCharacter).toBe('dale-pruitt');
    expect(state.pendingHandoff).toBeNull();
    expect(records).toContainEqual(expect.objectContaining({ kind: 'handoff_completed', from: 'mara-voss', to: 'dale-pruitt' }));
    expect(records.at(-1)).toEqual(expect.objectContaining({ kind: 'handoff_rejected', from: 'dale-pruitt', reason: 'no_rule' }));
  });

  it('a failed handoff keeps the first character and clears the pending handoff', () => {
    const { state } = run([
      ...TO_RAPPORT,
      { type: 'handoff_requested', reason: 'asked' },
      { type: 'handoff_failed', handoffId: 'escalate-to-dale@3', reason: 'timeout' },
    ]);
    expect(state.activeCharacter).toBe('mara-voss');
    expect(state.pendingHandoff).toBeNull();
  });

  it('rejects completion or failure for an unknown handoff id', () => {
    const { state, records } = run([
      ...TO_RAPPORT,
      { type: 'handoff_requested', reason: 'asked' },
      { type: 'handoff_completed', handoffId: 'escalate-to-dale@99' },
      { type: 'handoff_failed', handoffId: 'nope', reason: 'x' },
    ]);
    expect(records.filter((r) => r.kind === 'event_rejected')).toHaveLength(2);
    expect(state.activeCharacter).toBe('mara-voss');
    expect(state.pendingHandoff?.handoffId).toBe('escalate-to-dale@3');
  });

  it('rejects a handoff while the scenario is not running', () => {
    const { records } = run([...TO_RAPPORT, { type: 'pause' }, { type: 'handoff_requested', reason: 'asked' }]);
    expect(records.at(-1)).toEqual(expect.objectContaining({ kind: 'handoff_rejected', reason: 'not_running' }));
  });

  it('replay reproduces the handoff state', () => {
    const bodies: ScenarioEventBody[] = [
      ...TO_RAPPORT,
      { type: 'handoff_requested', reason: 'asked' },
      { type: 'handoff_completed', handoffId: 'escalate-to-dale@3' },
    ];
    const events: ScenarioEvent[] = bodies.map((b, i) => ({ ...b, seq: i + 1 }));
    expect(replay(def, events)).toEqual(run(bodies).state);
  });
});

describe('facts across a handoff (AC6.3)', () => {
  const afterHandoff = run([
    ...TO_RAPPORT,
    { type: 'handoff_requested', reason: 'asked' },
    { type: 'handoff_completed', handoffId: 'escalate-to-dale@3' },
  ]).state;
  const text = (id: string) => def.facts.find((f) => f.id === id)?.text ?? '';

  it("the new character never gets the previous character's undisclosed secrets, even when their conditions hold", () => {
    const s: ScenarioState = { ...afterHandoff, variables: { ...afterHandoff.variables, trust: 10, tension: 0 } };
    const ids = authorizedFacts(def, s).map((f) => f.id);
    expect(ids).not.toContain('deadline-flexibility');
    expect(ids).not.toContain('entry-point');
    expect(ids).toContain('crew-pressure');
    const prompt = buildDialogueInput(def, persona('dale-pruitt'), s, [], 'Hello?').system;
    expect(prompt).not.toContain(text('deadline-flexibility'));
    expect(prompt).not.toContain(text('entry-point'));
  });

  it('facts already disclosed in the call are shared with the new character', () => {
    const s: ScenarioState = { ...afterHandoff, disclosedFacts: ['entry-point'] };
    expect(authorizedFacts(def, s).map((f) => f.id)).toContain('entry-point');
    expect(buildDialogueInput(def, persona('dale-pruitt'), s, [], 'Hello?').system).toContain(text('entry-point'));
  });

  it("earlier turns of another character are context only, not the new character's own lines", () => {
    const input = buildDialogueInput(
      def,
      persona('dale-pruitt'),
      afterHandoff,
      [
        { speaker: 'trainee', text: 'Can I speak to your boss?' },
        { speaker: 'npc', text: 'Fine. Hold.', characterId: 'mara-voss' },
        { speaker: 'npc', text: 'Dale here.', characterId: 'dale-pruitt' },
      ],
      'Hi Dale.',
    );
    expect(input.system).toContain('EARLIER IN THIS CALL, BEFORE YOU TOOK OVER');
    expect(input.system).toContain('Trainee: Can I speak to your boss?');
    expect(input.system).toContain('Mara Voss: Fine. Hold.');
    expect(input.system).not.toContain('You are playing Mara Voss');
    expect(input.messages).toEqual([
      { role: 'assistant', content: 'Dale here.' },
      { role: 'user', content: 'Hi Dale.' },
    ]);
  });
});

describe('handoff schema validation (P4.1)', () => {
  function issuesFor(handoffs: unknown): string[] {
    const raw = structuredClone(demoScenario()) as unknown as Record<string, unknown>;
    raw.handoffs = handoffs;
    try {
      parseScenario(raw, 'test');
    } catch (e) {
      if (e instanceof ScenarioValidationError) return e.issues;
      throw e;
    }
    return [];
  }
  const rule = { id: 'h', from: 'mara-voss', to: 'dale-pruitt', when: { always: true }, reason: 'test' };

  it('accepts a scenario without handoffs', () => {
    const raw = structuredClone(demoScenario()) as unknown as Record<string, unknown>;
    delete raw.handoffs;
    expect(parseScenario(raw, 'test').handoffs).toEqual([]);
  });

  it('rejects unknown characters, self handoffs, duplicate ids and bad conditions', () => {
    expect(issuesFor([{ ...rule, to: 'ghost' }]).some((i) => i.startsWith('handoffs[0].to'))).toBe(true);
    expect(issuesFor([{ ...rule, from: 'ghost' }]).some((i) => i.startsWith('handoffs[0].from'))).toBe(true);
    expect(issuesFor([{ ...rule, to: 'mara-voss' }]).some((i) => i.includes('cannot hand off to itself'))).toBe(true);
    expect(issuesFor([rule, rule]).some((i) => i.includes('duplicate id "h"'))).toBe(true);
    expect(issuesFor([{ ...rule, when: { stage: ['no-such-stage'] } }]).some((i) => i.startsWith('handoffs[0].when'))).toBe(true);
    expect(issuesFor([{ ...rule, extra: 1 }]).length).toBeGreaterThan(0);
  });
});

describe('handoff request detection (P4.2)', () => {
  it.each([
    'Can I speak to your boss?',
    'Let me talk to your supervisor.',
    'I want to talk to someone in charge.',
    'Could I speak with your manager, please?',
    'I need to escalate this to someone higher up.',
  ])('detects "%s"', (text) => {
    expect(isHandoffRequest(text)).toBe(true);
  });

  it.each(['Your boss will not like this.', 'I need more time.', 'Talk to me.', 'Who are you?', ''])('ignores "%s"', (text) => {
    expect(isHandoffRequest(text)).toBe(false);
  });
});

describe('HandoffController (P4.2, P4.3, AC6.1, AC6.4)', () => {
  async function setup() {
    const stack = makeStack({ handoffTimeoutMs: 20_000 });
    const { sessions, dialogue, model } = stack;
    const session = await sessions.registerCall(T, testCallSid(1));
    await sessions.attachConnection(T, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    const turn = (text: string) => dialogue.handleTurn(T, session, text);
    const toRapport = async () => {
      model.reply({ speech: 'Talk.' });
      await turn('Hello.');
      model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'i hear you' }] });
      await turn('I hear you.');
    };
    const status = async () => (await stack.repo.findById(T, session.id))?.status;
    const state = async () => (await stack.scenarios.load(T, session)).state;
    return { ...stack, session, turn, toRapport, status, state };
  }

  /** Requests a handoff and moves the session to HANDOFF_PENDING, as the relay connection does. */
  async function pending(s: Awaited<ReturnType<typeof setup>>) {
    await s.toRapport();
    const r = await s.turn('Can I speak to your boss?');
    if (!r.handoff) throw new Error('expected an authorized handoff');
    expect(await s.sessions.beginHandoff(T, s.session.id, r.handoff.handoffId)).toBe(true);
    return r.handoff;
  }

  it('refuses in character when the engine does not allow a handoff, without a model call', async () => {
    const s = await setup();
    const r = await s.turn('Can I speak to your boss?');
    expect(r.kind).toBe('handoff_refused');
    expect(persona('mara-voss').handoff.refusalLines).toContain(r.speech);
    expect(s.model.inputs).toHaveLength(0);
    expect((await s.state()).traineeTurns).toBe(1);
  });

  it('returns the bridge line and handoffData for an authorized handoff', async () => {
    const s = await setup();
    await s.toRapport();
    const r = await s.turn('Can I speak to your boss?');
    expect(r.kind).toBe('handoff');
    expect(r.speech).toBe(persona('mara-voss').handoff.bridgeLine);
    expect(JSON.parse(r.handoff?.handoffData ?? '')).toEqual({ v: 1, kind: 'handoff', handoffId: r.handoff?.handoffId });
    expect((await s.state()).pendingHandoff?.to).toBe('dale-pruitt');
  });

  it('completes on a matching Connect action callback and connects the next character', async () => {
    const s = await setup();
    const h = await pending(s);
    const r = await s.handoffs.onConnectEnded(T, { callSid: testCallSid(1), sessionStatus: 'ended', handoffData: h.handoffData });
    expect(r.kind).toBe('connect');
    if (r.kind !== 'connect') return;
    expect(r.persona.id).toBe('dale-pruitt');
    expect(r.greeting).toBe(persona('dale-pruitt').handoff.greeting);
    expect((await s.state()).activeCharacter).toBe('dale-pruitt');
    expect(s.handoffs.hasPendingTimer(s.session.id)).toBe(true);

    const attached = await s.sessions.attachConnection(T, { callSid: testCallSid(1), relaySessionId: 'VX2', reconnect: false });
    expect(attached?.handoffConnected).toBe(true);
    expect(await s.status()).toBe('ACTIVE');
    s.handoffs.connected(s.session.id);
    expect(s.handoffs.hasPendingTimer(s.session.id)).toBe(false);

    // The next turn is spoken by Dale, with Mara's turns as context only.
    s.model.reply({ speech: 'Talk fast, friend.' });
    expect(await s.turn('Hi Dale.')).toEqual({ speech: 'Talk fast, friend.', kind: 'npc' });
    const input = s.model.inputs.at(-1);
    expect(input?.system).toContain('You are playing Dale Pruitt');
    expect(input?.system).toContain(`Mara Voss: ${persona('mara-voss').handoff.bridgeLine}`);
    expect(input?.messages[0]).toEqual({ role: 'assistant', content: persona('dale-pruitt').handoff.greeting });
  });

  it.each([
    ['mismatched handoffData', 'ended', JSON.stringify({ v: 1, kind: 'handoff', handoffId: 'other@1' })],
    ['missing handoffData', 'ended', undefined],
    ['malformed handoffData', 'ended', '{not json'],
    ['a failed Relay session', 'failed', 'MATCH'],
  ])('fails the handoff on %s and ends the call', async (_label, sessionStatus, data) => {
    const s = await setup();
    const h = await pending(s);
    const r = await s.handoffs.onConnectEnded(T, {
      callSid: testCallSid(1),
      sessionStatus,
      handoffData: data === 'MATCH' ? h.handoffData : data,
    });
    expect(r).toEqual({ kind: 'hangup', message: HANDOFF_FAILED_MESSAGE });
    const st = await s.state();
    expect(st.activeCharacter).toBe('mara-voss');
    expect(st.pendingHandoff).toBeNull();
    const ended = await s.repo.findById(T, s.session.id);
    expect(ended?.status).toBe('ENDED');
    expect(ended?.endReason).toBe('handoff_failed');
    expect(s.memory.history(s.session.id)).toHaveLength(0);
  });

  it('stores requested, authorized and completed handoff events with the correlation ID (AC6.5)', async () => {
    const s = await setup();
    const h = await pending(s);
    await s.handoffs.onConnectEnded(T, { callSid: testCallSid(1), sessionStatus: 'ended', handoffData: h.handoffData });
    const events = await s.repo.listScenarioEvents(T, s.session.id);
    const requested = events.find((e) => e.type === 'handoff_requested');
    expect(JSON.parse(requested?.records ?? '[]')).toContainEqual(expect.objectContaining({ kind: 'handoff_authorized', handoffId: h.handoffId }));
    expect(events.some((e) => e.type === 'handoff_completed')).toBe(true);
    expect(events.every((e) => e.correlationId === s.session.correlationId)).toBe(true);
    const logs = s.sink.records().filter((r) => typeof r.msg === 'string' && r.msg.startsWith('handoff'));
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.every((r) => r.correlationId === s.session.correlationId)).toBe(true);
  });

  it('logs a refused handoff with the reason and the correlation ID (AC6.2)', async () => {
    const s = await setup();
    await s.turn('Can I speak to your boss?');
    const refused = s.sink.records().find((r) => r.msg === 'handoff refused');
    expect(refused?.correlationId).toBe(s.session.correlationId);
    expect(refused?.rejected).toEqual(expect.objectContaining({ kind: 'handoff_rejected', reason: 'condition_not_met' }));
  });

  it('hangs up without a message for an unknown call', async () => {
    const s = await setup();
    expect(await s.handoffs.onConnectEnded(T, { callSid: testCallSid(9), sessionStatus: 'ended', handoffData: undefined })).toEqual({
      kind: 'hangup',
    });
  });

  it('ends the session when the Relay session ends without a handoff', async () => {
    const s = await setup();
    const r = await s.handoffs.onConnectEnded(T, { callSid: testCallSid(1), sessionStatus: 'completed', handoffData: undefined });
    expect(r).toEqual({ kind: 'hangup' });
    expect((await s.repo.findById(T, s.session.id))?.endReason).toBe('connect_completed');
  });

  it('a duplicate callback after completion does not complete the handoff twice', async () => {
    const s = await setup();
    const h = await pending(s);
    await s.handoffs.onConnectEnded(T, { callSid: testCallSid(1), sessionStatus: 'ended', handoffData: h.handoffData });
    const again = await s.handoffs.onConnectEnded(T, { callSid: testCallSid(1), sessionStatus: 'ended', handoffData: h.handoffData });
    expect(again.kind).toBe('hangup');
    const st = await s.state();
    expect(st.activeCharacter).toBe('dale-pruitt');
    expect(st.pendingHandoff).toBeNull();
    // Known limitation (phase-4 report): a duplicate callback is treated as a call end.
    expect(await s.status()).toBe('ENDED');
  });

  it('times out a handoff that never completes', async () => {
    const s = await setup();
    const h = await pending(s);
    s.handoffs.armTimeout(T, s.session.id, h.handoffId);
    s.timers.runAll();
    await waitFor(async () => (await s.status()) === 'ENDED');
    expect((await s.repo.findById(T, s.session.id))?.endReason).toBe('handoff_timeout');
    expect((await s.state()).pendingHandoff).toBeNull();
  });

  it('times out when the next character never connects after completion', async () => {
    const s = await setup();
    const h = await pending(s);
    await s.handoffs.onConnectEnded(T, { callSid: testCallSid(1), sessionStatus: 'ended', handoffData: h.handoffData });
    s.timers.runAll();
    await waitFor(async () => (await s.status()) === 'ENDED');
    expect((await s.repo.findById(T, s.session.id))?.endReason).toBe('handoff_timeout');
  });

  it('the timeout does nothing once the next character is connected', async () => {
    const s = await setup();
    const h = await pending(s);
    await s.handoffs.onConnectEnded(T, { callSid: testCallSid(1), sessionStatus: 'ended', handoffData: h.handoffData });
    await s.sessions.attachConnection(T, { callSid: testCallSid(1), relaySessionId: 'VX2', reconnect: false });
    s.handoffs.connected(s.session.id);
    s.timers.runAll();
    await new Promise((r) => setTimeout(r, 20));
    expect(await s.status()).toBe('ACTIVE');
  });
});
