import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, secretValues } from '../../src/config/env.js';
import { TEST_AUTH_TOKEN, TEST_BASE_URL, TEST_ENCRYPTION_KEY } from '../helpers.js';

const base = { PUBLIC_BASE_URL: TEST_BASE_URL, TWILIO_AUTH_TOKEN: TEST_AUTH_TOKEN, TRANSCRIPT_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY };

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

describe('privacy and retention settings (P5.6, P5.7)', () => {
  it('defaults to 30 and 90 days, an hourly purge, and no trainee linking', () => {
    const c = loadConfig(base);
    expect(c.retention).toEqual({ transcriptDays: 30, auditDays: 90, scoreDays: 365 });
    expect(c.purgeIntervalMs).toBe(3_600_000);
    expect(c.traineeKeySecret).toBeUndefined();
  });

  it('rejects a short trainee key secret and out-of-range retention, without echoing values', () => {
    const issues = issuesOf({ ...base, TRAINEE_KEY_SECRET: 'short-secret', TRANSCRIPT_RETENTION_DAYS: '0', AUDIT_RETENTION_DAYS: '99999' });
    expect(issues.some((i) => i.startsWith('TRAINEE_KEY_SECRET'))).toBe(true);
    expect(issues.some((i) => i.startsWith('TRANSCRIPT_RETENTION_DAYS'))).toBe(true);
    expect(issues.some((i) => i.startsWith('AUDIT_RETENTION_DAYS'))).toBe(true);
    expect(issues.join(' ')).not.toContain('short-secret');
  });

  it('requires a valid transcript encryption key and never echoes it (G9)', () => {
    const noKey = { PUBLIC_BASE_URL: TEST_BASE_URL, TWILIO_AUTH_TOKEN: TEST_AUTH_TOKEN };
    expect(issuesOf(noKey).some((i) => i.startsWith('TRANSCRIPT_ENCRYPTION_KEY'))).toBe(true);
    const short = Buffer.from('too-short').toString('base64');
    const issues = issuesOf({ ...base, TRANSCRIPT_ENCRYPTION_KEY: short });
    expect(issues.join(' ')).toMatch(/exactly 32 bytes/);
    expect(issues.join(' ')).not.toContain(short);
    expect(issuesOf({ ...base, TRANSCRIPT_ENCRYPTION_PREVIOUS_KEYS: 'nocolon' }).join(' ')).toMatch(/id:base64/);
    const c = loadConfig({ ...base, TRANSCRIPT_ENCRYPTION_KEY_ID: 'k2', TRANSCRIPT_ENCRYPTION_PREVIOUS_KEYS: `k1:${TEST_ENCRYPTION_KEY}` });
    expect(c.encryption.active.id).toBe('k2');
    expect(c.encryption.previous.map((k) => k.id)).toEqual(['k1']);
    expect(secretValues(c)).toContain(TEST_ENCRYPTION_KEY);
  });

  it('treats the trainee key secret as a log secret', () => {
    const secret = 'z'.repeat(40);
    expect(secretValues(loadConfig({ ...base, TRAINEE_KEY_SECRET: secret }))).toContain(secret);
  });
});
