import type { Clock } from '../simulation/session-service.js';

/**
 * Fixed-window rate limiter keyed by an arbitrary string (client IP for webhooks).
 * In-memory, so limits are per process. Acceptable for a single-instance deployment.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly clock: Clock,
  ) {}

  /** Returns true if the request is allowed. */
  allow(key: string): boolean {
    const now = this.clock.now().getTime();
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 });
      this.prune(now);
      return true;
    }
    w.count += 1;
    return w.count <= this.limit;
  }

  private prune(now: number): void {
    if (this.windows.size < 10_000) return;
    for (const [k, w] of this.windows) {
      if (now - w.start >= this.windowMs) this.windows.delete(k);
    }
  }
}
