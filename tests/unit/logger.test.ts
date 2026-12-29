import { describe, expect, it } from 'vitest';
import { scrub } from '../../src/observability/logger.js';
import { FICTIONAL_CALLER, LogSink, makeLogger, TEST_AUTH_TOKEN } from '../helpers.js';

describe('logger redaction (P1.3, AC1.8)', () => {
  it('removes a canary secret wherever it appears', () => {
    const sink = new LogSink();
    const log = makeLogger(sink);
    log.info(`token is ${TEST_AUTH_TOKEN}`);
    log.info({ nested: { value: TEST_AUTH_TOKEN } }, 'object field');
    log.error({ err: new Error(`failed with ${TEST_AUTH_TOKEN}`) }, 'error field');
    log.child({ ctx: TEST_AUTH_TOKEN }).warn('child binding');
    expect(sink.lines).toHaveLength(4);
    expect(sink.text).not.toContain(TEST_AUTH_TOKEN);
    expect(sink.text).toContain('[REDACTED]');
  });

  it('drops sensitive fields by name', () => {
    const sink = new LogSink();
    const log = makeLogger(sink);
    log.info({ voicePrompt: 'my name is someone', from: FICTIONAL_CALLER, token: 'abc' }, 'fields');
    const rec = sink.records()[0];
    expect(rec?.voicePrompt).toBe('[REDACTED]');
    expect(rec?.from).toBe('[REDACTED]');
    expect(rec?.token).toBe('[REDACTED]');
  });

  it('masks phone numbers in free text, keeping the last two digits', () => {
    expect(scrub(`call from ${FICTIONAL_CALLER} now`, [])).toBe('call from +***42 now');
  });

  it('ignores secrets too short to scrub safely', () => {
    expect(scrub('abc', ['ab'])).toBe('abc');
  });
});
