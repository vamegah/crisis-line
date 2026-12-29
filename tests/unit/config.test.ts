import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/env.js';
import { TEST_AUTH_TOKEN, TEST_BASE_URL } from '../helpers.js';

const base = { PUBLIC_BASE_URL: TEST_BASE_URL, TWILIO_AUTH_TOKEN: TEST_AUTH_TOKEN };

function issuesOf(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) return e.issues;
    throw e;
  }
  return [];
}

describe('loadConfig (P1.2, AC1.5, AC1.9)', () => {
  it('loads a minimal valid environment with defaults', () => {
    const c = loadConfig(base);
    expect(c.port).toBe(8080);
    expect(c.defaultTenantId).toBe('demo-tenant');
    expect(c.relay.applicationReconnect).toBe(true);
    expect(c.relay.welcomeGreetingInterruptible).toBe('none');
    expect(c.relay.voice).toBeUndefined();
    expect(c.trustProxy).toBe(false);
  });

  it('fails when required variables are missing', () => {
    const issues = issuesOf({});
    expect(issues.some((i) => i.startsWith('PUBLIC_BASE_URL'))).toBe(true);
    expect(issues.some((i) => i.startsWith('TWILIO_AUTH_TOKEN'))).toBe(true);
  });

  it('rejects a non-https public URL', () => {
    expect(issuesOf({ ...base, PUBLIC_BASE_URL: 'http://crisisline.test' })[0]).toMatch(/^PUBLIC_BASE_URL/);
  });

  it('strips a trailing slash from the public URL', () => {
    expect(loadConfig({ ...base, PUBLIC_BASE_URL: `${TEST_BASE_URL}/` }).publicBaseUrl).toBe(TEST_BASE_URL);
  });

  it('never includes secret values in error messages', () => {
    try {
      loadConfig({ ...base, PUBLIC_BASE_URL: 'not a url', PORT: 'abc' });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain(TEST_AUTH_TOKEN);
    }
  });

  it('treats empty optional values as unset', () => {
    const c = loadConfig({ ...base, TTS_PROVIDER: '', TTS_VOICE: '', CR_INTERRUPT_SENSITIVITY: '' });
    expect(c.relay.ttsProvider).toBeUndefined();
    expect(c.relay.interruptSensitivity).toBeUndefined();
  });

  it('validates documented enum values', () => {
    expect(issuesOf({ ...base, TTS_PROVIDER: 'Polly' })[0]).toMatch(/^TTS_PROVIDER/);
    expect(issuesOf({ ...base, CR_INTERRUPT_SENSITIVITY: 'extreme' })[0]).toMatch(/^CR_INTERRUPT_SENSITIVITY/);
    expect(issuesOf({ ...base, CR_WELCOME_GREETING_INTERRUPTIBLE: 'yes' })[0]).toMatch(
      /^CR_WELCOME_GREETING_INTERRUPTIBLE/,
    );
  });

  it('enforces turnMinSilence range 100..2000 and requires turnDetection', () => {
    expect(issuesOf({ ...base, CR_TURN_DETECTION: 'true', CR_TURN_MIN_SILENCE_MS: '50' })[0]).toMatch(
      /^CR_TURN_MIN_SILENCE_MS/,
    );
    expect(issuesOf({ ...base, CR_TURN_DETECTION: 'true', CR_TURN_MIN_SILENCE_MS: '2500' })[0]).toMatch(
      /^CR_TURN_MIN_SILENCE_MS/,
    );
    expect(issuesOf({ ...base, CR_TURN_MIN_SILENCE_MS: '500' })[0]).toBe(
      'CR_TURN_MIN_SILENCE_MS: turnMinSilence applies only when CR_TURN_DETECTION=true',
    );
    const ok = loadConfig({ ...base, CR_TURN_DETECTION: 'true', CR_TURN_MIN_SILENCE_MS: '500' });
    expect(ok.relay.turnMinSilenceMs).toBe(500);
  });

  it('requires a provider when a voice is set', () => {
    expect(issuesOf({ ...base, TTS_VOICE: 'some-voice' })[0]).toMatch(/TTS_VOICE requires TTS_PROVIDER/);
  });
});
