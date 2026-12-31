import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { TwilioVoiceTokenSigner } from '../../src/adapters/twilio/access-token.js';
import { ConfigError, secretValues } from '../../src/config/env.js';
import { callerKey } from '../../src/privacy/trainee-key.js';
import { BROWSER_TOKEN_TTL_S, CALL_PAGE_CSP, registerBrowserCall } from '../../src/voice/browser-call.js';
import { FailureCounter, FixedWindowRateLimiter } from '../../src/voice/rate-limit.js';
import { FakeClock, FICTIONAL_CALLER, makeConfig, testCallSid, TEST_TRAINEE_SECRET } from '../helpers.js';
import { postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

/**
 * Task B1, decision 0018: browser calling with a judge passcode. Offline: tokens are signed
 * locally with fake test-only identifiers, and no request reaches Twilio.
 */

// Fictional, test-only values in the documented formats. Not real Twilio identifiers.
const BROWSER_ENV = {
  TWILIO_ACCOUNT_SID: `AC${'0'.repeat(32)}`,
  TWILIO_API_KEY_SID: `SK${'1'.repeat(32)}`,
  TWILIO_API_KEY_SECRET: 'test-only-api-key-secret-not-real',
  TWILIO_TWIML_APP_SID: `AP${'2'.repeat(32)}`,
  BROWSER_CALL_PASSCODE: 'judge-passcode-test-only',
};
const IDENTITY = /^browser_[0-9a-f]{32}$/;

let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

/** Decodes a JWT and checks its HS256 signature with `secret`. */
function verifyJwt(token: string, secret: string): { header: Record<string, unknown>; payload: Record<string, unknown> } {
  const [h = '', p = '', s = ''] = token.split('.');
  const expected = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  expect(s).toBe(expected);
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
  return { header: decode(h), payload: decode(p) };
}

describe('browser calling settings', () => {
  it('is off unless every setting is present, and a partial set fails startup', () => {
    expect(makeConfig().browserCall).toBeUndefined();
    const partial = Object.fromEntries(Object.entries(BROWSER_ENV).filter(([k]) => k !== 'BROWSER_CALL_PASSCODE'));
    expect(() => makeConfig(partial)).toThrow(ConfigError);
    expect(() => makeConfig(partial)).toThrow(/missing: BROWSER_CALL_PASSCODE/);
  });

  it('defaults the browser tenant to DEFAULT_TENANT_ID and masks the two secrets', () => {
    const config = makeConfig(BROWSER_ENV);
    expect(config.browserCall).toMatchObject({ tenantId: 'demo-tenant', twimlAppSid: BROWSER_ENV.TWILIO_TWIML_APP_SID });
    expect(makeConfig({ ...BROWSER_ENV, BROWSER_TENANT_ID: 'judges' }).browserCall?.tenantId).toBe('judges');
    expect(secretValues(config)).toEqual(expect.arrayContaining([BROWSER_ENV.TWILIO_API_KEY_SECRET, BROWSER_ENV.BROWSER_CALL_PASSCODE]));
  });

  it.each([{ TWILIO_ACCOUNT_SID: 'AC123' }, { BROWSER_CALL_PASSCODE: 'short' }, { TWILIO_TWIML_APP_SID: `SK${'2'.repeat(32)}` }])('rejects %j', (bad) => {
    expect(() => makeConfig({ ...BROWSER_ENV, ...bad })).toThrow(ConfigError);
  });
});

describe('caller keys for browser identities', () => {
  it('gives our browser identities a key that differs from any phone key; other client: callers get none', () => {
    const id = `browser_${'a'.repeat(32)}`;
    const key = callerKey(TEST_TRAINEE_SECRET, `client:${id}`);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toBe(callerKey(TEST_TRAINEE_SECRET, FICTIONAL_CALLER));
    expect(callerKey(TEST_TRAINEE_SECRET, `client:${'b'.repeat(8)}`)).toBeUndefined();
    expect(callerKey(TEST_TRAINEE_SECRET, 'client:alice')).toBeUndefined();
    expect(callerKey(TEST_TRAINEE_SECRET, `client:${id}x`)).toBeUndefined();
  });
});

describe('token signer', () => {
  it('signs an outgoing-only Voice token for the TwiML App with the requested lifetime', () => {
    const signer = new TwilioVoiceTokenSigner({
      accountSid: BROWSER_ENV.TWILIO_ACCOUNT_SID,
      apiKeySid: BROWSER_ENV.TWILIO_API_KEY_SID,
      apiKeySecret: BROWSER_ENV.TWILIO_API_KEY_SECRET,
      twimlAppSid: BROWSER_ENV.TWILIO_TWIML_APP_SID,
    });
    const id = `browser_${'c'.repeat(32)}`;
    const { header, payload } = verifyJwt(signer.sign(id, 300), BROWSER_ENV.TWILIO_API_KEY_SECRET);
    expect(header).toMatchObject({ alg: 'HS256', cty: 'twilio-fpa;v=1' });
    expect(payload).toMatchObject({ iss: BROWSER_ENV.TWILIO_API_KEY_SID, sub: BROWSER_ENV.TWILIO_ACCOUNT_SID });
    expect(Number(payload.exp) - Number(payload.iat ?? payload.nbf)).toBe(300);
    const grants = payload.grants as { identity: string; voice: { outgoing?: { application_sid: string }; incoming?: { allow: boolean } } };
    expect(grants.identity).toBe(id);
    expect(grants.voice.outgoing?.application_sid).toBe(BROWSER_ENV.TWILIO_TWIML_APP_SID);
    expect(grants.voice.incoming?.allow ?? false).toBe(false);
  });

  it('refuses identities and lifetimes outside the documented limits', () => {
    const signer = new TwilioVoiceTokenSigner({ accountSid: 'a', apiKeySid: 'b', apiKeySecret: 'c', twimlAppSid: 'd' });
    expect(() => signer.sign('bad identity!', 300)).toThrow();
    expect(() => signer.sign('ok', 90_000)).toThrow();
  });
});

describe('/call/token', () => {
  /** The routes on their own, with a fake clock and a fake signer that records identities. */
  function routes(opts: { rate?: number; failures?: number } = {}) {
    const clock = new FakeClock();
    const issued: string[] = [];
    const app = Fastify();
    registerBrowserCall(app, {
      passcode: BROWSER_ENV.BROWSER_CALL_PASSCODE,
      signer: {
        sign: (identity, ttl) => {
          issued.push(identity);
          return `token-for-${identity}-${String(ttl)}`;
        },
      },
      rateLimiter: new FixedWindowRateLimiter(opts.rate ?? 5, 60_000, clock),
      failures: new FailureCounter(opts.failures ?? 50, 60 * 60_000, clock),
    });
    const post = (passcode: unknown) => app.inject({ method: 'POST', url: '/call/token', payload: { passcode } });
    return { app, clock, issued, post };
  }

  it('gives a 5-minute token for a fresh browser identity on the right passcode', async () => {
    const r = routes();
    const res = await r.post(BROWSER_ENV.BROWSER_CALL_PASSCODE);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(r.issued[0]).toMatch(IDENTITY);
    expect(res.json()).toEqual({ token: `token-for-${r.issued[0] ?? ''}-300`, ttlSeconds: BROWSER_TOKEN_TTL_S });
    await r.post(BROWSER_ENV.BROWSER_CALL_PASSCODE);
    expect(r.issued[1]).not.toBe(r.issued[0]);
  });

  it.each([['wrong-passcode-123'], [''], [123], [undefined]])('refuses passcode %j with 401 and no token', async (passcode) => {
    const r = routes();
    const res = await r.post(passcode);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'wrong passcode' });
    expect(r.issued).toEqual([]);
  });

  it('limits each client to 5 token requests a minute', async () => {
    const r = routes();
    for (let i = 0; i < 5; i += 1) expect((await r.post('nope-nope-nope')).statusCode).toBe(401);
    expect((await r.post(BROWSER_ENV.BROWSER_CALL_PASSCODE)).statusCode).toBe(429);
    r.clock.advance(60_000);
    expect((await r.post(BROWSER_ENV.BROWSER_CALL_PASSCODE)).statusCode).toBe(200);
  });

  it('pauses for everyone after 50 wrong passcodes in an hour, then recovers', async () => {
    const r = routes({ rate: 1000 });
    for (let i = 0; i < 50; i += 1) await r.post('guess-guess-guess');
    expect((await r.post(BROWSER_ENV.BROWSER_CALL_PASSCODE)).statusCode).toBe(503);
    expect(r.issued).toEqual([]);
    r.clock.advance(60 * 60_000);
    expect((await r.post(BROWSER_ENV.BROWSER_CALL_PASSCODE)).statusCode).toBe(200);
  });
});

describe('browser calling in the app', () => {
  it('is not served when browser calling is off', async () => {
    const h = await startHarness();
    current = h;
    expect((await h.built.app.inject({ method: 'GET', url: '/call' })).statusCode).toBe(404);
    expect((await h.built.app.inject({ method: 'POST', url: '/call/token', payload: { passcode: 'x' } })).statusCode).toBe(404);
  });

  it('serves the page and the pinned SDK from our own origin with a strict policy', async () => {
    const h = await startHarness(BROWSER_ENV);
    current = h;
    const page = await h.built.app.inject({ method: 'GET', url: '/call' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toBe(CALL_PAGE_CSP);
    expect(page.headers['permissions-policy']).toContain('microphone=(self)');
    expect(page.body).toContain('<script src="/call/twilio.min.js"></script>');
    expect(page.body).not.toMatch(/<script>(?!<)/);
    const sdk = await h.built.app.inject({ method: 'GET', url: '/call/twilio.min.js' });
    expect(sdk.statusCode).toBe(200);
    expect(sdk.body).toContain('Twilio.Device=Twilio.Device||Voice.Device');
  });

  it('a wrong passcode is logged without the passcode; a token is never logged', async () => {
    const h = await startHarness(BROWSER_ENV);
    current = h;
    await h.built.app.inject({ method: 'POST', url: '/call/token', payload: { passcode: 'my-wrong-guess-here' } });
    const ok = await h.built.app.inject({ method: 'POST', url: '/call/token', payload: { passcode: BROWSER_ENV.BROWSER_CALL_PASSCODE } });
    const { token } = ok.json<{ token: string }>();
    expect(h.sink.text).toContain('browser call token rejected: wrong passcode');
    expect(h.sink.text).toContain('browser call token issued');
    expect(h.sink.text).not.toContain('my-wrong-guess-here');
    expect(h.sink.text).not.toContain(BROWSER_ENV.BROWSER_CALL_PASSCODE);
    expect(h.sink.text).not.toContain(token);
  });

  it('a browser call ignores the page-chosen To and lands in the browser tenant', async () => {
    const h = await startHarness({ ...BROWSER_ENV, RATE_LIMIT_PER_MINUTE: '1000' });
    current = h;
    const now = new Date().toISOString();
    const other = { tenantId: 'other-org' };
    await h.repo.createTenant({ id: other.tenantId, name: 'Other Org', settings: {}, createdAt: now, updatedAt: now });
    await h.repo.mapNumber({ number: '+12065550177', tenantId: other.tenantId, createdAt: now });

    const browser = { ...voiceBody(testCallSid(1), `client:browser_${'d'.repeat(32)}`), To: '+12065550177' };
    expect((await postSigned(h, '/voice', browser)).statusCode).toBe(200);
    expect(await h.repo.findByCallSid(other, testCallSid(1))).toBeUndefined();
    const session = await h.repo.findByCallSid(TENANT, testCallSid(1));
    expect(session).toBeDefined();
    // The browser visit is linked to its own pseudonymous trainee.
    expect(session?.traineeId).toBeDefined();

    // The same To from a phone still goes to the mapped tenant.
    const phone = { ...voiceBody(testCallSid(2), FICTIONAL_CALLER), To: '+12065550177' };
    await postSigned(h, '/voice', phone);
    expect(await h.repo.findByCallSid(other, testCallSid(2))).toBeDefined();
  });

  it('a browser call webhook without a valid Twilio signature is rejected', async () => {
    const h = await startHarness(BROWSER_ENV);
    current = h;
    const body = new URLSearchParams(voiceBody(testCallSid(1), `client:browser_${'e'.repeat(32)}`)).toString();
    const res = await h.built.app.inject({
      method: 'POST',
      url: '/voice',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': 'forged' },
      payload: body,
    });
    expect(res.statusCode).toBe(403);
  });
});
