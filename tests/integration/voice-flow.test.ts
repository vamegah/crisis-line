import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../../src/app.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import {
  FICTIONAL_CALLED,
  FICTIONAL_CALLER,
  LogSink,
  makeConfig,
  makeLogger,
  makePersonas,
  makeRubrics,
  makeRegistry,
  FakeDialogueModel,
  persona,
  sign,
  TEST_AUTH_TOKEN,
  TEST_BASE_URL,
  testCallSid,
  waitFor,
} from '../helpers.js';

/**
 * End-to-end flow with fakes only: no network calls to Twilio or any model provider.
 * Twilio is simulated by computing real X-Twilio-Signature values with a dummy token.
 */
const TENANT = { tenantId: 'demo-tenant' };
const WSS_URL = 'wss://crisisline.test/relay';

interface Harness {
  built: BuiltApp;
  repo: InMemorySessionRepository;
  sink: LogSink;
  port: number;
  model: FakeDialogueModel;
}

let current: Harness | undefined;

async function start(env: Record<string, string> = {}): Promise<Harness> {
  const config = makeConfig({ RECONNECT_GRACE_MS: '200', RATE_LIMIT_PER_MINUTE: '5', ...env });
  const sink = new LogSink();
  const repo = new InMemorySessionRepository();
  const model = new FakeDialogueModel();
  const built = await buildApp({
    config,
    logger: makeLogger(sink),
    store: repo,
    registry: makeRegistry(),
    personas: makePersonas(),
    rubrics: makeRubrics(),
    publishedScenarios: new Set(['harbor-freight-ransomware@1.0.0']),
    model,
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (built.app.server.address() as AddressInfo).port;
  current = { built, repo, sink, port, model };
  return current;
}

afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

function webhookBody(callSid: string): Record<string, string> {
  return {
    CallSid: callSid,
    AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    From: FICTIONAL_CALLER,
    To: FICTIONAL_CALLED,
    CallStatus: 'ringing',
    Direction: 'inbound',
  };
}

async function postVoice(h: Harness, body: Record<string, string>, signature?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (signature !== undefined) headers['x-twilio-signature'] = signature;
  return h.built.app.inject({ method: 'POST', url: '/voice', headers, payload: new URLSearchParams(body).toString() });
}

function connectRelay(h: Harness, signature: string | undefined): Promise<WebSocket> {
  const headers: Record<string, string> = {};
  if (signature !== undefined) headers['x-twilio-signature'] = signature;
  const ws = new WebSocket(`ws://127.0.0.1:${String(h.port)}/relay`, { headers });
  return new Promise((resolve, reject) => {
    ws.once('open', () => {
      resolve(ws);
    });
    ws.once('unexpected-response', (_req, res) => {
      reject(new Error(`HTTP ${String(res.statusCode)}`));
    });
    ws.once('error', reject);
  });
}

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    ws.once('message', (data: Buffer) => {
      resolve(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
    });
  });
}

function closed(ws: WebSocket): Promise<void> {
  return new Promise((resolve) => ws.once('close', () => { resolve(); }));
}

/** Answers the consent question with DTMF 1 and waits for the confirmation line. */
async function consent(ws: WebSocket): Promise<void> {
  const reply = nextMessage(ws);
  ws.send(JSON.stringify({ type: 'dtmf', digit: '1' }));
  await reply;
}

describe('voice webhook (P1.6, AC1.1, AC1.4, AC2.1)', () => {
  it('returns Conversation Relay TwiML for a correctly signed request', async () => {
    const h = await start();
    const body = webhookBody(testCallSid(1));
    const res = await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/xml/);
    expect(res.body).toContain(`<ConversationRelay url="${WSS_URL}"`);
    expect(res.body).toMatch(/welcomeGreeting="[^"]*training simulation/);
    const session = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(session?.status).toBe('CREATED');
    expect(res.body).toContain(`<Parameter name="correlationId" value="${session?.correlationId ?? ''}"/>`);
  });

  it('rejects a missing signature with 403 and creates no session', async () => {
    const h = await start();
    const res = await postVoice(h, webhookBody(testCallSid(1)));
    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain('<Response>');
    expect(await h.repo.findByCallSid(TENANT, testCallSid(1))).toBeUndefined();
  });

  it('rejects a signature for a different body with 403', async () => {
    const h = await start();
    const signed = webhookBody(testCallSid(1));
    const res = await postVoice(h, webhookBody(testCallSid(2)), sign(`${TEST_BASE_URL}/voice`, signed));
    expect(res.statusCode).toBe(403);
  });

  it('rejects a malformed CallSid with 400', async () => {
    const h = await start();
    const body = { ...webhookBody(testCallSid(1)), CallSid: 'not-a-sid' };
    const res = await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    expect(res.statusCode).toBe(400);
  });

  it('does not create a second session for a duplicate webhook', async () => {
    const h = await start();
    const body = webhookBody(testCallSid(1));
    const sig = sign(`${TEST_BASE_URL}/voice`, body);
    await postVoice(h, body, sig);
    const first = await h.repo.findByCallSid(TENANT, testCallSid(1));
    await postVoice(h, body, sig);
    const second = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(second?.id).toBe(first?.id);
  });

  it('rate limits the webhook per client', async () => {
    const h = await start({ RATE_LIMIT_PER_MINUTE: '2' });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await postVoice(h, webhookBody(testCallSid(1)))).statusCode);
    expect(codes).toEqual([403, 403, 429]);
  });

  it('rejects oversized bodies', async () => {
    const h = await start();
    const res = await h.built.app.inject({
      method: 'POST',
      url: '/voice',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `CallSid=${'x'.repeat(20_000)}`,
    });
    expect(res.statusCode).toBe(413);
  });
});

describe('health and readiness (P1.10, AC1.5)', () => {
  it('reports live and ready, then not ready when the store is down', async () => {
    const h = await start();
    expect((await h.built.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    expect((await h.built.app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(200);
    h.repo.setAvailable(false);
    const res = await h.built.app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'not_ready' });
    expect((await h.built.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
  });
});

describe('relay websocket (P1.7, P1.12, AC1.2, AC1.3, AC1.7)', () => {
  it('refuses a handshake without a signature', async () => {
    const h = await start();
    await expect(connectRelay(h, undefined)).rejects.toThrow('HTTP 403');
  });

  it('refuses a handshake signed with the wrong token', async () => {
    const h = await start();
    await expect(connectRelay(h, sign(WSS_URL, {}, 'wrong-token'))).rejects.toThrow('HTTP 403');
  });

  it('returns 404 for other upgrade paths', async () => {
    const h = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${String(h.port)}/elsewhere`, {
      headers: { 'x-twilio-signature': sign(WSS_URL) },
    });
    await expect(
      new Promise((_res, rej) => ws.once('unexpected-response', (_q, r) => { rej(new Error(`HTTP ${String(r.statusCode)}`)); })),
    ).rejects.toThrow('HTTP 404');
  });

  it('runs a full call: webhook, setup, prompt, reply, normal close', async () => {
    const h = await start();
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const session = await h.repo.findByCallSid(TENANT, testCallSid(1));

    const ws = await connectRelay(h, sign(WSS_URL));
    ws.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX00000000000000000000000000000000',
        callSid: testCallSid(1),
        from: FICTIONAL_CALLER,
        to: FICTIONAL_CALLED,
        customParameters: { correlationId: session?.correlationId },
      }),
    );
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    await consent(ws);

    h.model.reply({ speech: 'I am here. Are you the one who decides?' });
    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'Is anyone there?', lang: 'en-US', last: true }));
    expect(await reply).toEqual({ type: 'text', token: 'I am here. Are you the one who decides?', last: true });
    // The model saw the persona prompt and the caller's words.
    expect(h.model.inputs[0]?.system).toContain('You are playing Mara Voss');
    expect(h.model.inputs[0]?.messages.at(-1)).toEqual({ role: 'user', content: 'Is anyone there?' });

    ws.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'I heard', durationUntilInterruptMs: 300 }));
    const done = closed(ws);
    ws.close(1000);
    await done;
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ENDED');

    const events = await h.repo.listEvents(TENANT, session?.id ?? '');
    expect(events.map((e) => `${e.type}:${e.to ?? ''}`)).toEqual([
      'session.created:CREATED',
      'session.transition:ACTIVE',
      'session.transition:ENDED',
    ]);
    expect(events.every((e) => e.correlationId === session?.correlationId)).toBe(true);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('reattaches the same session after a drop and reconnect', async () => {
    const h = await start({ RECONNECT_GRACE_MS: '5000' });
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const setup = { type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) };

    const ws1 = await connectRelay(h, sign(WSS_URL));
    ws1.send(JSON.stringify(setup));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    const gone = closed(ws1);
    ws1.terminate(); // abnormal close (1006)
    await gone;
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'DISCONNECTED');

    const ws2 = await connectRelay(h, sign(WSS_URL));
    ws2.send(JSON.stringify({ ...setup, connectionType: 'reconnect', reconnectAttempt: 1 }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    const s = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(s?.connectionCount).toBe(2);
    ws2.close(1000);
  });

  it('ends a dropped session when no reconnect arrives in time', async () => {
    const h = await start({ RECONNECT_GRACE_MS: '100' });
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const ws = await connectRelay(h, sign(WSS_URL));
    ws.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    ws.terminate();
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.endReason === 'reconnect_timeout');
  });

  it('stops the simulation on a stop phrase and then ends the Relay session', async () => {
    const h = await start({ SAFETY_END_DELAY_MS: '50' });
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const ws = await connectRelay(h, sign(WSS_URL));
    ws.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    const first = nextMessage(ws);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'Stop the simulation.', last: true }));
    expect((await first).token).toMatch(/Ending the simulation now/);
    expect(await nextMessage(ws)).toEqual({ type: 'end' });
    const s = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(s?.status).toBe('STOPPED_BY_TRAINEE');
    ws.close(1000);
  });

  it('refuses to resume a stopped session on reconnect', async () => {
    const h = await start({ SAFETY_END_DELAY_MS: '5000' });
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const ws1 = await connectRelay(h, sign(WSS_URL));
    ws1.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    const msg = nextMessage(ws1);
    ws1.send(JSON.stringify({ type: 'prompt', voicePrompt: 'This is a real emergency', last: true }));
    expect((await msg).token).toMatch(/local emergency number/);
    const gone = closed(ws1);
    ws1.terminate();
    await gone;

    const ws2 = await connectRelay(h, sign(WSS_URL));
    const closedAgain = closed(ws2);
    ws2.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1), connectionType: 'reconnect' }));
    await closedAgain;
    expect((await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status).toBe('SAFETY_STOPPED');
  });

  it('records scenario events for each caller turn, without caller speech', async () => {
    const h = await start();
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const ws = await connectRelay(h, sign(WSS_URL));
    ws.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    await consent(ws);
    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'unique words for this check', last: true }));
    await reply;
    const session = await h.repo.findByCallSid(TENANT, testCallSid(1));
    await waitFor(async () => (await h.repo.listScenarioEvents(TENANT, session?.id ?? '')).length === 2);
    const events = await h.repo.listScenarioEvents(TENANT, session?.id ?? '');
    expect(events.map((e) => [e.seq, e.type])).toEqual([
      [1, 'trainee_turn'],
      [2, 'npc_turn'],
    ]);
    expect(JSON.stringify(events)).not.toContain('unique words');
    ws.close(1000);
  });

  it('keeps the auth token, caller numbers and caller speech out of all logs', async () => {
    const h = await start();
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    await postVoice(h, body, 'bad-signature');
    const ws = await connectRelay(h, sign(WSS_URL));
    ws.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1), from: FICTIONAL_CALLER }));
    await consent(ws);
    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'private caller words', last: true }));
    await reply;
    ws.close(1000);
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ENDED');

    expect(h.sink.lines.length).toBeGreaterThan(0);
    expect(h.sink.text).not.toContain(TEST_AUTH_TOKEN);
    expect(h.sink.text).not.toContain(FICTIONAL_CALLER);
    expect(h.sink.text).not.toContain(FICTIONAL_CALLED);
    expect(h.sink.text).not.toContain('private caller words');
  });
});

describe('character handoff through Connect action (P4.2, P4.3, AC6.1, AC6.4)', () => {
  const ACTION_URL = `${TEST_BASE_URL}/voice/action`;

  async function postAction(h: Harness, body: Record<string, string>, signature?: string) {
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
    if (signature !== undefined) headers['x-twilio-signature'] = signature;
    return h.built.app.inject({ method: 'POST', url: '/voice/action', headers, payload: new URLSearchParams(body).toString() });
  }

  function actionBody(extra: Record<string, string>): Record<string, string> {
    return {
      AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
      CallSid: testCallSid(1),
      CallStatus: 'in-progress',
      SessionId: 'VX1',
      SessionDuration: '42',
      ...extra,
    };
  }

  async function prompt(ws: WebSocket, voicePrompt: string): Promise<Record<string, unknown>> {
    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt, last: true }));
    return reply;
  }

  it('the voice TwiML sets the Connect action URL', async () => {
    const h = await start();
    const body = webhookBody(testCallSid(1));
    const res = await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    expect(res.body).toContain(`<Connect action="${ACTION_URL}">`);
  });

  it('rejects an unsigned or wrongly signed action callback with 403', async () => {
    const h = await start();
    const body = actionBody({ SessionStatus: 'ended' });
    expect((await postAction(h, body)).statusCode).toBe(403);
    expect((await postAction(h, body, sign(ACTION_URL, body, 'wrong-token'))).statusCode).toBe(403);
  });

  it('hands the call from Mara to Dale: bridge line, end with handoffData, new TwiML, second Relay session', async () => {
    const h = await start({ HANDOFF_END_DELAY_MS: '20' });
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const ws1 = await connectRelay(h, sign(WSS_URL));
    ws1.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    await consent(ws1);

    h.model.reply({ speech: 'Talk.' });
    await prompt(ws1, 'Hello.');
    h.model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'i hear you' }] });
    await prompt(ws1, 'I hear you.');

    const bridge = await prompt(ws1, 'Can I speak to your boss?');
    const end = await nextMessage(ws1);
    expect(bridge).toEqual({ type: 'text', token: persona('mara-voss').handoff.bridgeLine, last: true, interruptible: false });
    expect(end.type).toBe('end');
    const handoffData = String(end.handoffData);
    expect(JSON.parse(handoffData)).toMatchObject({ v: 1, kind: 'handoff' });
    expect((await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status).toBe('HANDOFF_PENDING');

    // Twilio closes the first Relay session, then requests the action URL.
    const gone = closed(ws1);
    ws1.close(1000);
    await gone;
    const action = actionBody({ SessionStatus: 'ended', HandoffData: handoffData });
    const res = await postAction(h, action, sign(ACTION_URL, action));
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(`welcomeGreeting="${persona('dale-pruitt').handoff.greeting}"`);
    expect(res.body).toContain(`<Connect action="${ACTION_URL}">`);
    const session = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(res.body).toContain(`<Parameter name="correlationId" value="${session?.correlationId ?? ''}"/>`);

    const ws2 = await connectRelay(h, sign(WSS_URL));
    ws2.send(JSON.stringify({ type: 'setup', sessionId: 'VX2', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    expect(h.built.handoffs.hasPendingTimer(session?.id ?? '')).toBe(false);

    h.model.reply({ speech: 'Talk fast, friend.' });
    expect(await prompt(ws2, 'Hi Dale.')).toEqual({ type: 'text', token: 'Talk fast, friend.', last: true });
    expect(h.model.inputs.at(-1)?.system).toContain('You are playing Dale Pruitt');
    const done = closed(ws2);
    ws2.close(1000);
    await done;
  });

  it('a failed handoff hangs up with an out-of-character message', async () => {
    const h = await start({ HANDOFF_END_DELAY_MS: '20' });
    const body = webhookBody(testCallSid(1));
    await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const ws = await connectRelay(h, sign(WSS_URL));
    ws.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    await consent(ws);
    h.model.reply({ speech: 'Talk.' });
    await prompt(ws, 'Hello.');
    h.model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'i hear you' }] });
    await prompt(ws, 'I hear you.');
    await prompt(ws, 'Can I speak to your boss?');
    await nextMessage(ws);

    const action = actionBody({ SessionStatus: 'failed' });
    const res = await postAction(h, action, sign(ACTION_URL, action));
    expect(res.body).toMatch(/<Say>Sorry, the training simulator could not connect the next character[^<]*<\/Say><Hangup\/>/);
    const s = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(s?.status).toBe('ENDED');
    expect(s?.endReason).toBe('handoff_failed');
    ws.close(1000);
  });
});

describe('consent, transcripts and trainees over a call (P5.1, P5.4, P5.5, AC2.5, AC7.8)', () => {
  async function openCall(h: Harness, from = FICTIONAL_CALLER) {
    const body = { ...webhookBody(testCallSid(1)), From: from };
    const res = await postVoice(h, body, sign(`${TEST_BASE_URL}/voice`, body));
    const ws = await connectRelay(h, sign(WSS_URL));
    ws.send(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
    await waitFor(async () => (await h.repo.findByCallSid(TENANT, testCallSid(1)))?.status === 'ACTIVE');
    const session = await h.repo.findByCallSid(TENANT, testCallSid(1));
    return { res, ws, session };
  }
  async function say(ws: WebSocket, voicePrompt: string) {
    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt, last: true }));
    return reply;
  }

  it('asks for consent after the training notice and turns on DTMF', async () => {
    const h = await start();
    const { res, ws } = await openCall(h);
    expect(res.body).toMatch(/welcomeGreeting="Welcome to CrisisLine\. This is a training simulation[^"]*press 1 or say I agree/);
    expect(res.body).toContain('dtmfDetection="true"');
    // Callers are told who may read the transcript before they agree (decision 0008).
    expect(res.body).toContain('and your trainer can review it');
    ws.close(1000);
  });

  it('saves a redacted transcript only after DTMF consent, with an audit entry', async () => {
    const h = await start();
    const { ws, session } = await openCall(h);
    expect(session?.consentStatus).toBe('pending');
    const confirm = nextMessage(ws);
    ws.send(JSON.stringify({ type: 'dtmf', digit: '1' }));
    expect((await confirm).token).toMatch(/transcript will be saved/);

    h.model.reply({ speech: 'Talk.' });
    await say(ws, 'My name is Jordan, reach me at jordan@example.test or 206 555 0142.');
    const id = session?.id ?? '';
    // At rest the text is encrypted (G9); the app's store decrypts it.
    const raw = await h.repo.listTranscript(TENANT, id);
    expect(raw.every((t) => t.text.startsWith('enc:v1:k1:'))).toBe(true);
    expect(JSON.stringify(raw)).not.toContain('reach me at');
    const turns = await h.built.store.listTranscript(TENANT, id);
    expect(turns.map((t) => [t.turnId, t.speaker])).toEqual([
      ['T1', 'trainee'],
      ['N2', 'npc'],
    ]);
    expect(turns[0]?.text).toBe('My name is [name], reach me at [email] or [phone].');
    const audit = await h.repo.listAudit(TENANT);
    expect(audit.map((a) => a.action)).toContain('consent.granted');
    expect(JSON.stringify(audit)).not.toContain('Jordan');
    ws.close(1000);
  });

  it('saves nothing when the caller says no, and the simulation still runs', async () => {
    const h = await start();
    const { ws, session } = await openCall(h);
    expect((await say(ws, 'No.')).token).toMatch(/Nothing you say will be saved/);
    h.model.reply({ speech: 'Talk.' });
    expect((await say(ws, 'Hello there.')).token).toBe('Talk.');
    const id = session?.id ?? '';
    expect(await h.repo.listTranscript(TENANT, id)).toEqual([]);
    expect((await h.repo.findById(TENANT, id))?.consentStatus).toBe('declined');
    expect(await h.repo.listConsents(TENANT, id)).toEqual([expect.objectContaining({ outcome: 'declined', method: 'voice' })]);
    ws.close(1000);
  });

  it('links the call to a pseudonymous trainee without storing or logging the number', async () => {
    const h = await start();
    const { ws, session } = await openCall(h);
    const traineeId = session?.traineeId ?? '';
    expect(traineeId).not.toBe('');
    const trainee = await h.repo.findTrainee(TENANT, traineeId);
    expect(trainee?.callerKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(trainee)).not.toContain('5550142');
    ws.close(1000);
    await waitFor(async () => (await h.repo.findById(TENANT, session?.id ?? ''))?.status === 'ENDED');
    expect(h.sink.text).not.toContain(FICTIONAL_CALLER);
    expect(h.sink.text).not.toContain(trainee?.callerKey ?? 'missing');
  });

  it('scores the session automatically when the call ends (P6.4)', async () => {
    const h = await start();
    const { ws, session } = await openCall(h);
    const confirm = nextMessage(ws);
    ws.send(JSON.stringify({ type: 'dtmf', digit: '1' }));
    await confirm;
    h.model.reply({ speech: 'Talk.' });
    await say(ws, 'What would it take to give us more time?');
    const done = closed(ws);
    ws.close(1000);
    await done;
    const id = session?.id ?? '';
    await waitFor(async () => (await h.repo.listScores(TENANT, id)).length === 1);
    const [score] = await h.repo.listScores(TENANT, id);
    expect(score).toMatchObject({ status: 'scored', rubricVersion: '1.0.0', reason: 'session_end', traineeId: session?.traineeId });
    const fb = await h.built.scoring.feedback(TENANT, score?.id ?? '');
    const moment = fb?.moments.find((m) => m.turnId === 'T1' && m.dimension === 'open-questions');
    expect(moment?.text).toBe('What would it take to give us more time?');
    // G2: timestamped highlight, seconds since the call started.
    expect(typeof moment?.at).toBe('string');
    expect(moment?.offsetSeconds).toBeGreaterThanOrEqual(0);
  });

  it('does not link calls when no trainee key secret is configured', async () => {
    const h = await start({ TRAINEE_KEY_SECRET: '' });
    const { ws, session } = await openCall(h);
    expect(session?.traineeId).toBeUndefined();
    ws.close(1000);
  });
});
