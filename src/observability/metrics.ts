/**
 * In-process metrics (AC10.2, design.md section 11). Exported through logs and the admin-only
 * `GET /api/metrics`; no external monitoring service in CORE. Figures cover this process since
 * it started and reset on restart.
 *
 * Turn latency is measured from the moment the final `prompt` message is handled to the moment
 * the first `text` reply for it is sent. It does not include Twilio speech recognition, network
 * time or text-to-speech.
 */

/** Monotonic milliseconds (injected so tests are exact). */
export interface Monotonic {
  now(): number;
}

export const systemMonotonic: Monotonic = { now: () => performance.now() };

const MAX_SAMPLES = 2000;

export interface LatencySummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

function summarize(samples: readonly number[]): LatencySummary {
  const sorted = [...samples].sort((a, b) => a - b);
  // Nearest-rank percentile.
  const rank = (p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
  const r = (x: number) => Math.round(x * 100) / 100;
  return { count: sorted.length, p50: r(rank(50)), p95: r(rank(95)), max: r(sorted.at(-1) ?? 0) };
}

export type Counter =
  | 'interruptions'
  | 'model_failures'
  /** A streamed reply stopped after some sentences (check failed, timeout, model error). */
  | 'model_streams_stopped'
  | 'scenarios_completed'
  | 'sessions_ended'
  | 'calls_rejected_caller_busy'
  | 'calls_rejected_tenant_busy'
  | 'calls_ended_max_duration'
  | 'alerts_call_dropped'
  | 'alerts_handoff_failed'
  | 'alerts_model_unavailable'
  | 'alerts_scoring_failed';

export class Metrics {
  private readonly latency = new Map<string, number[]>();
  private readonly latencyByCharacter = new Map<string, number[]>();
  private readonly counters = new Map<Counter, number>();

  private static push(map: Map<string, number[]>, key: string, ms: number): void {
    const list = map.get(key) ?? [];
    list.push(ms);
    if (list.length > MAX_SAMPLES) list.splice(0, list.length - MAX_SAMPLES);
    map.set(key, list);
  }

  /**
   * Keeps the most recent samples per turn kind and, for character turns, per character (G3).
   * Turns that no character answers (safety, consent) have no character.
   */
  recordTurnLatency(kind: string, ms: number, characterId?: string): void {
    Metrics.push(this.latency, kind, ms);
    if (characterId !== undefined) Metrics.push(this.latencyByCharacter, characterId, ms);
  }

  increment(name: Counter, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  snapshot(): {
    turnLatencyMs: { all: LatencySummary; byKind: Record<string, LatencySummary>; byCharacter: Record<string, LatencySummary> };
    counters: Record<string, number>;
    note: string;
  } {
    const sorted = (m: Map<string, number[]>) =>
      Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, summarize(v)]));
    return {
      turnLatencyMs: { all: summarize([...this.latency.values()].flat()), byKind: sorted(this.latency), byCharacter: sorted(this.latencyByCharacter) },
      counters: Object.fromEntries([...this.counters].sort(([a], [b]) => (a < b ? -1 : 1))),
      note: 'Server-side only: from the final prompt message to the first text reply. Excludes Twilio speech recognition, network and text-to-speech. Since process start.',
    };
  }
}
