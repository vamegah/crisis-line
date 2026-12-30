import { afterEach, describe, expect, it } from 'vitest';
import { setPin, type AdminContext } from '../../src/admin/commands.js';
import { escapeXmlAttr } from '../../src/voice/twiml.js';
import {
  CONSENT_QUESTION,
  MENU_DEFAULT_MESSAGE,
  MENU_RETRY_MESSAGE,
  OPENING_GREETING,
  PIN_FAILED_MESSAGE,
  PIN_PROMPT,
  PIN_RETRY_MESSAGE,
  TRAINING_NOTICE,
} from '../../src/safety/notices.js';
import { sequentialIds, sign, TEST_BASE_URL, testCallSid } from '../helpers.js';
import { postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

/** G6 scenario menu and G13 PIN, through the real webhook routes with signed requests. */
let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const MENU = 'harbor-freight-ransomware@1.0.0,cobalt-ridge-billing-dispute@1.0.0,kestrel-lane-outage-bridge@1.0.0';
const CALLER = '+12065550142';
const OTHER_CALLER = '+12065550143';
const LOOSE = { RATE_LIMIT_PER_MINUTE: '1000', MAX_CONCURRENT_CALLS_PER_CALLER: '50' };

async function start(env: Record<string, string>): Promise<Harness> {
  current = await startHarness({ ...LOOSE, ...env });
  return current;
}

const greeting = (body: string) => /welcomeGreeting="([^"]*)"/.exec(body)?.[1];
const attempt = (body: string) => /\?attempt=(\d)/.exec(body)?.[1];
const step = (h: Harness, path: string, callSid: string, digits: string | undefined, from = CALLER) =>
  postSigned(h, path, { ...voiceBody(callSid, from), ...(digits === undefined ? {} : { Digits: digits }) });
const session = async (h: Harness, callSid: string) => {
  const s = await h.repo.findByCallSid(TENANT, callSid);
  if (!s) throw new Error('no session');
  return s;
};
const admin = (h: Harness): AdminContext => ({ store: h.repo, tenant: TENANT, now: () => new Date(), newId: sequentialIds('adm') });
async function traineeWithPin(h: Harness, key: string) {
  const t = await h.repo.getOrCreateTrainee(TENANT, { callerKey: key, newId: `trainee-${key}`, now: new Date().toISOString() });
  return setPin(admin(h), { traineeId: t.id });
}

describe('no setup steps (unchanged behavior)', () => {
  it('PIN off and one menu entry give the pre-G6 TwiML', async () => {
    const h = await start({});
    const res = await postSigned(h, '/voice', voiceBody(testCallSid(1), CALLER));
    expect(res.body).not.toContain('<Gather');
    expect(res.body).not.toContain('<Say>');
    expect(greeting(res.body)).toBe(escapeXmlAttr(OPENING_GREETING));
  });

  it('rejects a bad signature, a bad attempt parameter and an unknown call on the setup routes', async () => {
    const h = await start({ SCENARIO_MENU: MENU });
    const body = { ...voiceBody(testCallSid(1), CALLER), Digits: '1' };
    const forged = await h.built.app.inject({
      method: 'POST',
      url: '/voice/menu?attempt=1',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sign(`${TEST_BASE_URL}/voice/menu?attempt=2`, body) },
      payload: new URLSearchParams(body).toString(),
    });
    expect(forged.statusCode).toBe(403);
    expect((await step(h, '/voice/menu?attempt=4', testCallSid(1), '1')).statusCode).toBe(400);
    expect((await step(h, '/voice/pin', testCallSid(1), '1')).statusCode).toBe(400);
    const unknown = await step(h, '/voice/menu?attempt=1', testCallSid(9), '1');
    expect(unknown.body).toContain('unavailable');
    expect(await h.repo.findByCallSid(TENANT, testCallSid(9))).toBeUndefined();
  });
});

describe('scenario menu (G6)', () => {
  it('speaks the notice before the menu, outside the <Gather>, then starts the chosen scenario', async () => {
    const h = await start({ SCENARIO_MENU: MENU });
    const callSid = testCallSid(1);
    const first = await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    const noticeAt = first.body.indexOf(`<Say>${escapeXmlAttr(TRAINING_NOTICE)}</Say>`);
    const gatherAt = first.body.indexOf('<Gather');
    expect(noticeAt).toBeGreaterThan(0);
    expect(gatherAt).toBeGreaterThan(noticeAt);
    expect(first.body.slice(gatherAt)).not.toContain('Welcome to CrisisLine');
    expect(first.body).toContain(`action="${TEST_BASE_URL}/voice/menu?attempt=1"`);
    expect(first.body).toContain('numDigits="1"');
    expect(first.body).toContain('actionOnEmptyResult="true"');
    expect(first.body).toContain('Press 3 for Kestrel Lane Logistics: outage bridge command.');
    expect(first.body).not.toContain('<Connect');

    const chosen = await step(h, '/voice/menu?attempt=1', callSid, '3');
    expect(chosen.body).toContain('<ConversationRelay');
    // The notice was already spoken; Relay asks for consent only.
    expect(greeting(chosen.body)).toBe(escapeXmlAttr(CONSENT_QUESTION));
    expect(chosen.body).toContain('voice="en-US-Neural2-I"');
    const s = await session(h, callSid);
    expect([s.scenarioId, s.scenarioVersion, s.status]).toEqual(['kestrel-lane-outage-bridge', '1.0.0', 'CREATED']);
    const events = await h.repo.listEvents(TENANT, s.id);
    expect(events.map((e) => `${e.type}:${e.reason}`)).toContain('session.setup:menu:kestrel-lane-outage-bridge@1.0.0');
  });

  it('repeats the menu on a wrong key or no key, then starts the first scenario', async () => {
    const h = await start({ SCENARIO_MENU: MENU });
    const callSid = testCallSid(1);
    await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    const wrong = await step(h, '/voice/menu?attempt=1', callSid, '7');
    expect(wrong.body).toContain(`<Say>${MENU_RETRY_MESSAGE}</Say><Gather`);
    expect(attempt(wrong.body)).toBe('2');
    const none = await step(h, '/voice/menu?attempt=2', callSid, undefined);
    expect(none.body).not.toContain(MENU_RETRY_MESSAGE);
    expect(attempt(none.body)).toBe('3');
    const last = await step(h, '/voice/menu?attempt=3', callSid, '');
    expect(greeting(last.body)).toBe(escapeXmlAttr(`${MENU_DEFAULT_MESSAGE} ${CONSENT_QUESTION}`));
    expect((await session(h, callSid)).scenarioId).toBe('harbor-freight-ransomware');
  });

  it('a menu callback after the simulation started changes nothing', async () => {
    const h = await start({ SCENARIO_MENU: MENU });
    const callSid = testCallSid(1);
    await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    await step(h, '/voice/menu?attempt=1', callSid, '2');
    await h.built.sessions.attachConnection(TENANT, { callSid, relaySessionId: 'VX1', reconnect: false });
    const late = await step(h, '/voice/menu?attempt=1', callSid, '3');
    expect(late.body).toContain('<ConversationRelay');
    expect((await session(h, callSid)).scenarioId).toBe('cobalt-ridge-billing-dispute');
    // A repeated voice webhook does not create a second session or reset the choice.
    await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    expect((await h.repo.listSessions(TENANT)).length).toBe(1);
    expect((await session(h, callSid)).scenarioId).toBe('cobalt-ridge-billing-dispute');
  });

  it('refuses to start with a menu entry that is not published', async () => {
    await expect(startHarness({ SCENARIO_MENU: 'harbor-freight-ransomware@1.0.0,nope-scenario@1.0.0' })).rejects.toThrow(/nope-scenario@1.0.0/);
  });
});

describe('trainee PIN (G13)', () => {
  const PIN_ON = { PIN_ENTRY_ENABLED: 'true' };

  it('asks for a PIN after the notice and does not link by number yet', async () => {
    const h = await start(PIN_ON);
    const callSid = testCallSid(1);
    const res = await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    expect(res.body.indexOf(`<Say>${escapeXmlAttr(TRAINING_NOTICE)}</Say>`)).toBeLessThan(res.body.indexOf('<Gather'));
    expect(res.body).toContain(`<Say>${PIN_PROMPT}</Say>`);
    expect(res.body).toContain(`action="${TEST_BASE_URL}/voice/pin?attempt=1"`);
    expect(res.body).toContain('numDigits="8"');
    expect((await session(h, callSid)).traineeId).toBeUndefined();
  });

  it('a valid PIN links its trainee, ahead of the caller-number link, and is never logged', async () => {
    const h = await start(PIN_ON);
    const { traineeId, pin } = await traineeWithPin(h, 'pin-owner');
    const callSid = testCallSid(1);
    await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    const res = await step(h, '/voice/pin?attempt=1', callSid, pin);
    expect(greeting(res.body)).toBe(escapeXmlAttr(`Thank you. ${CONSENT_QUESTION}`));
    const s = await session(h, callSid);
    expect(s.traineeId).toBe(traineeId);
    expect((await h.repo.listEvents(TENANT, s.id)).map((e) => e.reason)).toContain('pin:harbor-freight-ransomware@1.0.0');
    expect(h.sink.text).not.toContain(pin);
    expect(JSON.stringify(await h.repo.listEvents(TENANT, s.id))).not.toContain(pin);
  });

  it('no PIN links by caller number as before', async () => {
    const h = await start(PIN_ON);
    const callSid = testCallSid(1);
    await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    const res = await step(h, '/voice/pin?attempt=1', callSid, '');
    expect(greeting(res.body)).toBe(escapeXmlAttr(CONSENT_QUESTION));
    expect((await session(h, callSid)).traineeId).toBeDefined();
  });

  it('three wrong PINs continue unlinked', async () => {
    const h = await start(PIN_ON);
    await traineeWithPin(h, 'pin-owner');
    const callSid = testCallSid(1);
    await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    const r1 = await step(h, '/voice/pin?attempt=1', callSid, '00000000');
    expect(r1.body).toContain(`<Say>${PIN_RETRY_MESSAGE}</Say>`);
    expect(attempt(r1.body)).toBe('2');
    const r2 = await step(h, '/voice/pin?attempt=2', callSid, '123');
    expect(attempt(r2.body)).toBe('3');
    const r3 = await step(h, '/voice/pin?attempt=3', callSid, '99999999');
    expect(greeting(r3.body)).toBe(escapeXmlAttr(`${PIN_FAILED_MESSAGE} ${CONSENT_QUESTION}`));
    expect((await session(h, callSid)).traineeId).toBeUndefined();
  });

  it('after 10 failed entries from one caller in an hour, the PIN step is skipped for that caller only', async () => {
    const h = await start(PIN_ON);
    let n = 0;
    const failCall = async () => {
      const callSid = testCallSid(++n);
      await postSigned(h, '/voice', voiceBody(callSid, CALLER));
      for (const a of [1, 2, 3]) await step(h, `/voice/pin?attempt=${String(a)}`, callSid, '00000000');
    };
    await failCall();
    await failCall();
    await failCall();
    // 9 failures so far; one more reaches the limit and ends the PIN step at once.
    const callSid = testCallSid(++n);
    await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    const tenth = await step(h, '/voice/pin?attempt=1', callSid, '00000000');
    expect(tenth.body).toContain(PIN_FAILED_MESSAGE);
    const blocked = await postSigned(h, '/voice', voiceBody(testCallSid(++n), CALLER));
    expect(blocked.body).not.toContain('<Gather');
    expect(greeting(blocked.body)).toBe(escapeXmlAttr(OPENING_GREETING));
    expect((await session(h, testCallSid(n))).traineeId).toBeDefined();
    const other = await postSigned(h, '/voice', voiceBody(testCallSid(++n), OTHER_CALLER));
    expect(other.body).toContain(PIN_PROMPT);
  });
});

describe('assignments on the call (G6)', () => {
  const dueIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  async function enrolled(h: Harness) {
    const { traineeId, pin } = await traineeWithPin(h, 'assigned');
    await h.repo.createCohort(TENANT, { id: 'cohort-1', name: 'Team', createdAt: new Date().toISOString() });
    await h.repo.addCohortMember(TENANT, { cohortId: 'cohort-1', kind: 'trainee', memberId: traineeId });
    return { traineeId, pin };
  }
  const assign = (h: Harness, id: string, scenarioId: string, dueAt = dueIn(7)) =>
    h.repo.createAssignment(TENANT, { id, cohortId: 'cohort-1', scenarioId, scenarioVersion: '1.0.0', dueAt, createdBy: 'user:u', createdAt: new Date().toISOString() });

  it('a single open assignment skips the menu and starts that scenario', async () => {
    const h = await start({ PIN_ENTRY_ENABLED: 'true', SCENARIO_MENU: MENU });
    const { pin } = await enrolled(h);
    await assign(h, 'a-1', 'cobalt-ridge-billing-dispute');
    const callSid = testCallSid(1);
    await postSigned(h, '/voice', voiceBody(callSid, CALLER));
    const res = await step(h, '/voice/pin?attempt=1', callSid, pin);
    expect(res.body).toContain('<ConversationRelay');
    expect(res.body).not.toContain('<Gather');
    expect(res.body).toContain('voice="en-US-Neural2-C"');
    const s = await session(h, callSid);
    expect(s.scenarioId).toBe('cobalt-ridge-billing-dispute');
    expect((await h.repo.listEvents(TENANT, s.id)).map((e) => e.reason)).toContain('assignment:cobalt-ridge-billing-dispute@1.0.0');
  });

  it('two open assignments, or an overdue one, still play the menu', async () => {
    const h = await start({ PIN_ENTRY_ENABLED: 'true', SCENARIO_MENU: MENU });
    const { pin } = await enrolled(h);
    await assign(h, 'a-1', 'cobalt-ridge-billing-dispute');
    await assign(h, 'a-2', 'kestrel-lane-outage-bridge');
    await postSigned(h, '/voice', voiceBody(testCallSid(1), CALLER));
    expect((await step(h, '/voice/pin?attempt=1', testCallSid(1), pin)).body).toContain('/voice/menu?attempt=1');

    const h2 = await start({ PIN_ENTRY_ENABLED: 'true', SCENARIO_MENU: MENU });
    const second = await enrolled(h2);
    await assign(h2, 'a-1', 'cobalt-ridge-billing-dispute', new Date(Date.now() - 60_000).toISOString());
    await postSigned(h2, '/voice', voiceBody(testCallSid(1), CALLER));
    expect((await step(h2, '/voice/pin?attempt=1', testCallSid(1), second.pin)).body).toContain('/voice/menu?attempt=1');
    await h.built.app.close();
  });
});
