import type { Logger } from 'pino';
import {
  CONSENT_DECLINED_MESSAGE,
  CONSENT_GRANTED_MESSAGE,
  CONSENT_NO_ANSWER_MESSAGE,
  CONSENT_REPEAT_MESSAGE,
} from '../safety/notices.js';
import type { Clock } from '../simulation/session-service.js';
import type { ConsentStatus, PrivacyRepository, SessionRepository, TenantContext } from '../store/types.js';
import type { ConsentAnswer } from './consent.js';

export interface ConsentServiceDeps {
  repo: SessionRepository & PrivacyRepository;
  clock: Clock;
  logger: Logger;
  /** Unclear answers allowed before the call continues as declined. */
  maxUnclearAnswers: number;
}

export interface ConsentResponse {
  status: ConsentStatus;
  /** What the caller hears next. Undefined when consent was already decided. */
  message: string | undefined;
}

/**
 * Records the transcript consent decision (AC2.5). Every decision writes a consent record and
 * an audit entry with ids only. The session's `consentStatus` is the single switch that
 * TranscriptService checks before every write.
 */
export class ConsentService {
  private readonly unclear = new Map<string, number>();

  constructor(private readonly deps: ConsentServiceDeps) {}

  async respond(
    ctx: TenantContext,
    sessionId: string,
    input: { method: 'dtmf' | 'voice'; answer: ConsentAnswer },
  ): Promise<ConsentResponse> {
    const session = await this.deps.repo.findById(ctx, sessionId);
    if (!session) throw new Error('unknown session');
    if (session.consentStatus !== 'pending') return { status: session.consentStatus, message: undefined };

    if (input.answer === 'unclear') {
      const n = (this.unclear.get(sessionId) ?? 0) + 1;
      this.unclear.set(sessionId, n);
      if (n <= this.deps.maxUnclearAnswers) return { status: 'pending', message: CONSENT_REPEAT_MESSAGE };
      await this.decide(ctx, sessionId, 'declined', 'none');
      return { status: 'declined', message: CONSENT_NO_ANSWER_MESSAGE };
    }
    await this.decide(ctx, sessionId, input.answer, input.method);
    return {
      status: input.answer,
      message: input.answer === 'granted' ? CONSENT_GRANTED_MESSAGE : CONSENT_DECLINED_MESSAGE,
    };
  }

  private async decide(
    ctx: TenantContext,
    sessionId: string,
    outcome: 'granted' | 'declined',
    method: 'dtmf' | 'voice' | 'none',
  ): Promise<void> {
    this.unclear.delete(sessionId);
    const session = await this.deps.repo.findById(ctx, sessionId);
    if (!session) throw new Error('unknown session');
    const at = this.deps.clock.now().toISOString();
    await this.deps.repo.recordConsent(ctx, { sessionId, kind: 'transcript', method, outcome, at });
    session.consentStatus = outcome;
    session.updatedAt = at;
    await this.deps.repo.save(ctx, session);
    await this.deps.repo.appendAudit(ctx, {
      actor: session.traineeId === undefined ? 'caller' : `trainee:${session.traineeId}`,
      action: `consent.${outcome}`,
      target: `session:${sessionId}`,
      details: JSON.stringify({ kind: 'transcript', method }),
      correlationId: session.correlationId,
      at,
    });
    this.deps.logger.info({ correlationId: session.correlationId, sessionId, outcome, method }, 'transcript consent recorded');
  }
}
