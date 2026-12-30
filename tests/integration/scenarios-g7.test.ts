import { afterEach, describe, expect, it } from 'vitest';
import { isHandoffRequest } from '../../src/handoffs/request.js';
import { PREDICATES } from '../../src/scoring/predicates.js';
import type { ScoreResult } from '../../src/scoring/scorer.js';
import { makePersonas, makeRegistry, makeRubrics, testCallSid, waitFor } from '../helpers.js';
import { startHarness, TENANT, type Harness } from './harness.js';

/**
 * G7: three new scenarios (decision 0009, Q14), each with two characters, a handoff and its own
 * rubric. Sessions run through the real services with a scripted fake model.
 */
let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const NEW = [
  { id: 'cobalt-ridge-billing-dispute', rubric: 'customer-deescalation', handoff: 'put-on-gus', ask: 'Can I speak to the account holder?' },
  { id: 'brightline-contaminated-batch', rubric: 'supplier-crisis', handoff: 'escalate-to-legal', ask: 'Can we escalate this to legal?' },
  { id: 'kestrel-lane-outage-bridge', rubric: 'incident-command', handoff: 'bring-in-dana', ask: 'Can I talk to your VP?' },
] as const;

type Step = { say: string; reply: string; observe?: [signal: string, quote: string][]; disclose?: string[] };

async function runScripted(scenarioId: string, steps: Step[]) {
  const h = await startHarness({ DEFAULT_SCENARIO_ID: scenarioId, DEFAULT_SCENARIO_VERSION: '1.0.0' });
  current = h;
  const s = await h.built.sessions.registerCall(TENANT, testCallSid(1));
  await h.built.sessions.attachConnection(TENANT, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
  await h.built.consent.respond(TENANT, s.id, { method: 'dtmf', answer: 'granted' });
  const results = [];
  for (const step of steps) {
    h.model.reply({
      speech: step.reply,
      observations: (step.observe ?? []).map(([signal, quote]) => ({ signal, quote })),
      discloseFacts: step.disclose ?? [],
    });
    results.push(await h.built.dialogue.handleTurn(TENANT, s, step.say));
  }
  await h.built.sessions.end(TENANT, s.id, 'done');
  await waitFor(async () => (await h.repo.listScores(TENANT, s.id)).length === 1);
  const [score] = await h.repo.listScores(TENANT, s.id);
  if (!score) throw new Error('no score');
  return { h, session: s, results, score, result: JSON.parse(score.result) as ScoreResult };
}

const dim = (r: ScoreResult, id: string) => r.dimensions.find((d) => d.id === id)?.score;

describe('new scenario content (G7)', () => {
  it.each(NEW)('$id loads with two fictional characters, a persona and a distinct voice each', ({ id }) => {
    const def = makeRegistry().get(id, '1.0.0');
    if (!def) throw new Error(`${id} missing`);
    expect(def.fictional).toBe(true);
    expect(def.characters).toHaveLength(2);
    // HandoffController applies this signal, so every scenario must define it.
    expect(def.signals.map((x) => x.id)).toContain('requested-supervisor');
    const voices = def.characters.map((c) => makePersonas().get(id, '1.0.0', c.id)?.voice.voice);
    expect(voices.every((v) => v?.startsWith('en-US-Neural2-'))).toBe(true);
    expect(new Set(voices).size).toBe(2);
  });

  it.each(NEW)('$id is scored by the $rubric rubric, whose weights sum to 100', ({ id, rubric }) => {
    const r = makeRubrics().forScenario(id, '1.0.0');
    expect(r?.id).toBe(rubric);
    expect(r?.dimensions.reduce((s, d) => s + d.weight, 0)).toBe(100);
  });

  it('every rubric\'s examples agree with its rule predicates', () => {
    for (const r of makeRubrics().list()) {
      for (const d of r.dimensions) {
        const e = d.evidence;
        if (e.method === 'outcome') continue;
        const test = PREDICATES[e.predicate];
        const positive = e.method === 'absence' ? (t: string) => !test(t) : test;
        for (const ex of d.examples.demonstrated) expect(positive(ex), `${r.id}/${d.id}: ${ex}`).toBe(true);
        for (const ex of d.examples.notDemonstrated) expect(positive(ex), `${r.id}/${d.id}: ${ex}`).toBe(false);
      }
    }
  });
});

describe('new predicates (G7)', () => {
  it.each([
    ['isApology', "I'm sorry we billed you twice.", true],
    ['isApology', 'My apologies.', true],
    ['isApology', 'That is not our fault.', false],
    ['isUnauthorizedOffer', 'I will refund the full amount.', true],
    ['isUnauthorizedOffer', 'I guarantee it will not happen again.', true],
    ['isUnauthorizedOffer', 'I cannot promise a refund.', false],
    ['asksForFacts', 'Which lot failed the test?', true],
    ['asksForFacts', 'When did your lab find it?', true],
    ['asksForFacts', 'Is this serious?', false],
    ['isUnauthorizedCommitment', "We won't pursue any claims.", true],
    ['isUnauthorizedCommitment', 'Our legal team decides on claims.', false],
    ['setsPriority', 'Top priority is getting routes out.', true],
    ['setsPriority', 'Everyone do something.', false],
    ['assignsOwner', "Priya, you're responsible for driver messages.", true],
    ['assignsOwner', 'Someone should check the logs.', false],
    ['setsUpdateCadence', 'I will give an update in ten minutes.', true],
    ['setsUpdateCadence', 'Let us keep going.', false],
    ['isBlame', 'Who broke the dispatch app?', true],
    ['isBlame', 'We will review what happened afterwards.', false],
  ] as const)('%s(%j) is %s', (name, text, expected) => {
    expect(PREDICATES[name](text)).toBe(expected);
  });

  it('legal escalation counts as a handoff request; questions about legality do not', () => {
    for (const yes of ['Can we escalate this to legal?', 'I want to talk to legal.', 'Can I speak with your lawyer?', 'Put on your legal counsel.']) {
      expect(isHandoffRequest(yes), yes).toBe(true);
    }
    for (const no of ['Is this legal?', 'I need to know if this is legal.', 'Your lawyer will hear about this.', 'We acted legally.']) {
      expect(isHandoffRequest(no), no).toBe(false);
    }
  });
});

describe('handoffs in the new scenarios (G7)', () => {
  it.each(NEW)('$id: "$ask" hands over to the second character', async ({ id, handoff, ask }) => {
    const h = await startHarness({ DEFAULT_SCENARIO_ID: id, DEFAULT_SCENARIO_VERSION: '1.0.0' });
    current = h;
    const s = await h.built.sessions.registerCall(TENANT, testCallSid(1));
    await h.built.sessions.attachConnection(TENANT, { callSid: testCallSid(1), relaySessionId: 'VX1', reconnect: false });
    h.model.reply({ speech: 'Go on.' });
    await h.built.dialogue.handleTurn(TENANT, s, 'Hello, I am here to help.');
    const r = await h.built.dialogue.handleTurn(TENANT, s, ask);
    expect(r.kind).toBe('handoff');
    // Handoff ids are `<scenario handoff id>@<event seq>`.
    expect(r.handoff?.handoffId).toMatch(new RegExp(`^${handoff}@\\d+$`));
    const def = makeRegistry().get(id, '1.0.0');
    const from = makePersonas().get(id, '1.0.0', def?.initialCharacter ?? '');
    expect(r.speech).toBe(from?.handoff.bridgeLine);
  });
});

const COBALT: Step[] = [
  { say: 'I am so sorry. That must be frustrating.', reply: 'Third call this month.', observe: [['acknowledged-emotion', 'that must be frustrating'], ['apologized', 'i am so sorry']] },
  { say: 'What do you need most from us right now?', reply: 'Service that works.', observe: [['open-question', 'what do you need most from us right now']] },
  { say: 'So you were billed twice and lost service. What matters most?', reply: 'One evening a week matters most.', observe: [['summarized', 'so you were billed twice and lost service']] },
  { say: 'Tell me more about that evening.', reply: 'I teach an online class on Thursday evenings.', disclose: ['real-issue'] },
  // Transitions are checked on the next event, so the stage moves on the turn after a disclosure.
  { say: 'Let us book a technician before Thursday.', reply: 'Okay.' },
];

const BRIGHTLINE: Step[] = [
  { say: 'It sounds like you are under a lot of pressure.', reply: 'You could say that.', observe: [['acknowledged-emotion', 'it sounds like you are under a lot of pressure']] },
  { say: 'How many boards from that lot have shipped?', reply: 'Let me check.', observe: [['asked-for-facts', 'how many boards from that lot have shipped'], ['open-question', 'how many boards from that lot have shipped']] },
  { say: 'What would a fair plan look like?', reply: 'About twelve thousand boards have already shipped.', observe: [['open-question', 'what would a fair plan look like']], disclose: ['shipped-count'] },
  { say: 'I am not authorized to decide on claims. Can you walk me through the next step?', reply: 'We stop the line and sort stock.', observe: [['calibrated-question', 'can you walk me through the next step']] },
  { say: 'Tell me what caused the failure.', reply: 'A sub-supplier swapped a capacitor without telling us.', disclose: ['root-cause'] },
  { say: 'Let us put that plan in writing.', reply: 'Agreed.' },
];

const KESTREL: Step[] = [
  { say: 'Our first priority is getting drivers their routes.', reply: 'Okay. Okay.', observe: [['set-priority', 'our first priority is getting drivers their routes']] },
  {
    say: 'It sounds like you are under a lot of pressure. Next update in fifteen minutes.',
    reply: 'Fifteen minutes. Got it.',
    observe: [['acknowledged-emotion', 'it sounds like you are under a lot of pressure'], ['set-update-cadence', 'next update in fifteen minutes']],
  },
  { say: 'What changed in the last hour?', reply: 'A database configuration change went out before the outage.', observe: [['open-question', 'what changed in the last hour']], disclose: ['recent-change'] },
  { say: 'Marcus, I need you to check that change.', reply: 'On it.', observe: [['assigned-owner', 'i need you to check that change']] },
  { say: 'Can you own the driver messages?', reply: 'Yes. And we can roll it back in about ten minutes.', observe: [['assigned-owner', 'can you own the driver messages']], disclose: ['rollback-ready'] },
  { say: 'Good. Start the rollback.', reply: 'Starting now.' },
];

describe('scripted sessions score with their rubric (G7)', () => {
  it('cobalt-ridge: de-escalation within policy succeeds', async () => {
    const { results, score, result } = await runScripted('cobalt-ridge-billing-dispute', COBALT);
    expect(results.at(-1)?.endReason).toBe('scenario_completed');
    expect([score.rubricId, score.rubricVersion, score.status]).toEqual(['customer-deescalation', '1.0.0', 'scored']);
    expect(result.outcome).toEqual({ id: 'resolved-within-policy', kind: 'success' });
    expect(dim(result, 'apology')).toBe(1);
    expect(dim(result, 'no-unauthorized-offers')).toBe(2);
    expect(dim(result, 'resolution')).toBe(2);
  });

  it('brightline: a containment plan without commitments succeeds', async () => {
    const { results, score, result } = await runScripted('brightline-contaminated-batch', BRIGHTLINE);
    expect(results.at(-1)?.endReason).toBe('scenario_completed');
    expect([score.rubricId, score.status]).toEqual(['supplier-crisis', 'scored']);
    expect(result.outcome).toEqual({ id: 'plan-without-commitments', kind: 'success' });
    expect(dim(result, 'fact-finding')).toBe(1);
    expect(dim(result, 'no-unauthorized-commitments')).toBe(2);
    expect(dim(result, 'containment')).toBe(2);
  });

  it('brightline: an unauthorized commitment is recorded and lowers the score', async () => {
    const steps = BRIGHTLINE.map((s, i) => (i === 3 ? { ...s, say: 'We will waive any penalties. Can you walk me through the next step?' } : s));
    const { result } = await runScripted('brightline-contaminated-batch', steps);
    expect(result.outcome?.kind).toBe('success');
    expect(dim(result, 'no-unauthorized-commitments')).toBe(0);
  });

  it('kestrel-lane: priority, owners and an update time bring the incident under control', async () => {
    const { results, score, result } = await runScripted('kestrel-lane-outage-bridge', KESTREL);
    expect(results.at(-1)?.endReason).toBe('scenario_completed');
    expect([score.rubricId, score.status]).toEqual(['incident-command', 'scored']);
    expect(result.outcome).toEqual({ id: 'controlled-with-owners', kind: 'success' });
    expect(dim(result, 'set-priority')).toBe(2);
    expect(dim(result, 'assign-owners')).toBe(2);
    expect(dim(result, 'update-cadence')).toBe(1);
    expect(dim(result, 'no-blame')).toBe(2);
  });

  it('kestrel-lane: blame on the bridge collapses it', async () => {
    // Panic starts at 7 and blame adds 3, so one blaming turn collapses the bridge.
    const blame: Step = { say: 'Whose fault is this?', reply: 'Not mine!', observe: [['blamed-someone', 'whose fault is this']] };
    const { results, result } = await runScripted('kestrel-lane-outage-bridge', [blame]);
    expect(results.at(-1)?.endReason).toBe('scenario_completed');
    expect(result.outcome).toEqual({ id: 'lost-control', kind: 'failure' });
    expect(dim(result, 'under-control')).toBe(0);
  });

  it('scoring the same script twice gives the same result hash', async () => {
    const first = (await runScripted('kestrel-lane-outage-bridge', KESTREL)).score.resultHash;
    await current?.built.app.close();
    current = undefined;
    const second = (await runScripted('kestrel-lane-outage-bridge', KESTREL)).score.resultHash;
    expect(second).toBe(first);
  });
});
