import { describe, expect, it } from 'vitest';
import { FixedWindowRateLimiter } from '../../src/voice/rate-limit.js';
import { FakeClock } from '../helpers.js';

describe('FixedWindowRateLimiter (P1.11, AC10.3)', () => {
  it('allows up to the limit per window, then refuses', () => {
    const clock = new FakeClock();
    const rl = new FixedWindowRateLimiter(3, 60_000, clock);
    expect([rl.allow('a'), rl.allow('a'), rl.allow('a'), rl.allow('a')]).toEqual([true, true, true, false]);
  });

  it('tracks keys independently', () => {
    const rl = new FixedWindowRateLimiter(1, 60_000, new FakeClock());
    expect(rl.allow('a')).toBe(true);
    expect(rl.allow('b')).toBe(true);
    expect(rl.allow('a')).toBe(false);
  });

  it('resets after the window passes', () => {
    const clock = new FakeClock();
    const rl = new FixedWindowRateLimiter(1, 60_000, clock);
    rl.allow('a');
    expect(rl.allow('a')).toBe(false);
    clock.advance(60_000);
    expect(rl.allow('a')).toBe(true);
  });
});
