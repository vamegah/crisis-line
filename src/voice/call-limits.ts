import type { Clock } from '../simulation/session-service.js';

/**
 * Concurrent call caps per caller and per tenant (AC10.3, decision 0007). In-memory, so the
 * counts are per process and reset on restart. A slot is reserved synchronously before any
 * await, so two simultaneous webhooks cannot both take the last slot. Slots are released when
 * the session ends, and expire after `staleAfterMs` in case an end is never observed.
 */
export type ReserveResult = { ok: true; token: symbol } | { ok: false; reason: 'caller_busy' | 'tenant_busy' };

interface Slot {
  tenantId: string;
  callerKey: string | undefined;
  sessionId: string | undefined;
  at: number;
}

export class CallLimiter {
  private readonly slots = new Map<symbol, Slot>();

  constructor(
    private readonly opts: { perCaller: number; perTenant: number; staleAfterMs: number; clock: Clock },
  ) {}

  private prune(): void {
    const now = this.opts.clock.now().getTime();
    for (const [k, s] of this.slots) if (now - s.at > this.opts.staleAfterMs) this.slots.delete(k);
  }

  /** `limits` overrides the default limits for this tenant (G10 tenant settings). */
  reserve(tenantId: string, callerKey: string | undefined, limits?: { perTenant: number; perCaller: number }): ReserveResult {
    this.prune();
    const perTenant = limits?.perTenant ?? this.opts.perTenant;
    const perCaller = limits?.perCaller ?? this.opts.perCaller;
    const active = [...this.slots.values()].filter((s) => s.tenantId === tenantId);
    if (active.length >= perTenant) return { ok: false, reason: 'tenant_busy' };
    if (callerKey !== undefined && active.filter((s) => s.callerKey === callerKey).length >= perCaller) {
      return { ok: false, reason: 'caller_busy' };
    }
    const token = Symbol('call-slot');
    this.slots.set(token, { tenantId, callerKey, sessionId: undefined, at: this.opts.clock.now().getTime() });
    return { ok: true, token };
  }

  /** Ties a reserved slot to the session it was used for. */
  bind(token: symbol, sessionId: string): void {
    const s = this.slots.get(token);
    if (s) s.sessionId = sessionId;
  }

  cancel(token: symbol): void {
    this.slots.delete(token);
  }

  release(sessionId: string): void {
    for (const [k, s] of this.slots) if (s.sessionId === sessionId) this.slots.delete(k);
  }

  active(tenantId: string): number {
    this.prune();
    return [...this.slots.values()].filter((s) => s.tenantId === tenantId).length;
  }
}
