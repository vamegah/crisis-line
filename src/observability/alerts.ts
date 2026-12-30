import type { Logger } from 'pino';
import type { Clock } from '../simulation/session-service.js';
import type { Metrics } from './metrics.js';

/**
 * Operational alerts (G5, brief section 6: "alerting on dropped calls or scoring failures").
 * Each alert is an error-level log line with `alert: <kind>` and message `ALERT`, so any log
 * pipeline can route it; a counter in the metrics; and an entry in the recent list returned by
 * `GET /api/metrics`. No external notification service is called (CORE has no outbound
 * integrations); forwarding to a pager is a log-pipeline rule.
 */
export type AlertKind = 'call_dropped' | 'handoff_failed' | 'model_unavailable' | 'scoring_failed';

export interface AlertRecord {
  kind: AlertKind;
  at: string;
  correlationId: string;
  sessionId: string | undefined;
  detail: string;
}

const MAX_RECENT = 50;

/** Session end reasons that mean something went wrong for the caller. */
export function alertForEndReason(reason: string | undefined): AlertKind | undefined {
  if (reason === undefined) return undefined;
  if (reason === 'reconnect_timeout' || reason.startsWith('ws_dropped_')) return 'call_dropped';
  if (reason === 'handoff_failed' || reason === 'handoff_timeout') return 'handoff_failed';
  if (reason === 'model_unavailable') return 'model_unavailable';
  return undefined;
}

export class Alerter {
  private readonly recentAlerts: AlertRecord[] = [];

  constructor(private readonly deps: { logger: Logger; clock: Clock; metrics: Metrics }) {}

  raise(kind: AlertKind, input: { correlationId: string; sessionId?: string; detail: string }): void {
    const record: AlertRecord = {
      kind,
      at: this.deps.clock.now().toISOString(),
      correlationId: input.correlationId,
      sessionId: input.sessionId,
      detail: input.detail,
    };
    this.recentAlerts.push(record);
    if (this.recentAlerts.length > MAX_RECENT) this.recentAlerts.splice(0, this.recentAlerts.length - MAX_RECENT);
    this.deps.metrics.increment(`alerts_${kind}`);
    this.deps.logger.error({ alert: kind, correlationId: input.correlationId, sessionId: input.sessionId, detail: input.detail }, 'ALERT');
  }

  /** Newest first. */
  recent(): AlertRecord[] {
    return [...this.recentAlerts].reverse();
  }
}
