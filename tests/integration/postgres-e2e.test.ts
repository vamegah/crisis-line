import { afterEach, describe, expect, it } from 'vitest';
import { createUser } from '../../src/admin/commands.js';
import { buildApp, type BuiltApp } from '../../src/app.js';
import {
  FakeDialogueModel,
  FICTIONAL_CALLER,
  LogSink,
  makeConfig,
  makeLogger,
  makePersonas,
  makeRegistry,
  makeRubrics,
  PUBLISHED_SCENARIOS,
  sequentialIds,
  sign,
  TEST_BASE_URL,
  testCallSid,
  waitFor,
} from '../helpers.js';
import { closePgStores, openPgStore, REAL_PG } from '../pg.js';

/** G12: one call through the whole app on the PostgreSQL store (pg-mem by default). */
let built: BuiltApp | undefined;
afterEach(async () => {
  await built?.app.close();
  built = undefined;
  await closePgStores();
});

const TENANT = { tenantId: 'demo-tenant' };

describe(`full call on the PostgreSQL store (${REAL_PG ? 'PostgreSQL' : 'pg-mem'}, G12)`, () => {
  it('runs webhook, consent, turns, scoring and the dashboard view', async () => {
    const { store } = await openPgStore();
    const model = new FakeDialogueModel();
    built = await buildApp({
      config: makeConfig(),
      logger: makeLogger(new LogSink()),
      store,
      registry: makeRegistry(),
      personas: makePersonas(),
      rubrics: makeRubrics(),
      publishedScenarios: new Set(PUBLISHED_SCENARIOS),
      model,
    });
    const callSid = testCallSid(1);
    const body = { CallSid: callSid, AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', From: FICTIONAL_CALLER, To: '+12065550199', CallStatus: 'ringing', Direction: 'inbound' };
    const voice = await built.app.inject({
      method: 'POST',
      url: '/voice',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sign(`${TEST_BASE_URL}/voice`, body) },
      payload: new URLSearchParams(body).toString(),
    });
    expect(voice.body).toContain('<ConversationRelay');

    const session = await built.sessions.findByCallSid(TENANT, callSid);
    if (!session?.traineeId) throw new Error('expected a linked trainee');
    await built.sessions.attachConnection(TENANT, { callSid, relaySessionId: 'VX1', reconnect: false });
    await built.consent.respond(TENANT, session.id, { method: 'dtmf', answer: 'granted' });
    model.reply({ speech: 'Talk.' });
    await built.dialogue.handleTurn(TENANT, session, 'What would it take to get more time?');
    model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'it sounds like you are under pressure' }] });
    await built.dialogue.handleTurn(TENANT, session, 'It sounds like you are under pressure.');
    await built.sessions.end(TENANT, session.id, 'done');
    const app = built;
    await waitFor(async () => (await app.store.listScores(TENANT, session.id)).length === 1);

    const admin = await createUser({ store: built.store, tenant: TENANT, now: () => new Date(), newId: sequentialIds('pg') }, { role: 'tenant_admin', label: 'pg-admin', days: 1 });
    const res = await built.app.inject({ method: 'GET', url: `/api/sessions/${session.id}`, headers: { authorization: `Bearer ${admin.token}` } });
    const view = res.json<{ transcript: { turns: { text: string }[] }; scores: { status: string }[]; timeline: unknown[] }>();
    expect(res.statusCode).toBe(200);
    expect(view.scores[0]?.status).toBe('scored');
    // Transcripts are stored encrypted (G9) and read back as text.
    expect(view.transcript.turns.map((t) => t.text)).toContain('It sounds like you are under pressure.');
    expect(view.timeline.length).toBeGreaterThan(2);
    expect((await built.app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
  });
});
