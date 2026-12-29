import { describe, expect, it } from 'vitest';
import { createTwilioSignatureValidator, websocketSignatureUrls } from '../../src/adapters/twilio/signature.js';
import { sign, TEST_AUTH_TOKEN, testCallSid } from '../helpers.js';

const url = 'https://crisisline.test/voice';
const params = { CallSid: testCallSid(1), AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' };

describe('Twilio signature validator (P1.5, AC1.1, AC1.2)', () => {
  const v = createTwilioSignatureValidator(TEST_AUTH_TOKEN);

  it('accepts a valid signature', () => {
    expect(v.isValid(sign(url, params), url, params)).toBe(true);
  });

  it('rejects a missing or empty signature', () => {
    expect(v.isValid(undefined, url, params)).toBe(false);
    expect(v.isValid('', url, params)).toBe(false);
  });

  it('rejects a tampered URL or body', () => {
    const s = sign(url, params);
    expect(v.isValid(s, 'https://crisisline.test/other', params)).toBe(false);
    expect(v.isValid(s, url, { ...params, CallSid: testCallSid(2) })).toBe(false);
  });

  it('rejects a signature made with a different token', () => {
    expect(v.isValid(sign(url, params, 'some-other-token'), url, params)).toBe(false);
  });

  it('lists wss and https forms for the websocket URL', () => {
    expect(websocketSignatureUrls('wss://crisisline.test/relay')).toEqual([
      'wss://crisisline.test/relay',
      'https://crisisline.test/relay',
    ]);
  });
});
