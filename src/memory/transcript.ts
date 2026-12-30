import type { Logger } from 'pino';
import type { HistoryTurn } from '../characters/prompt.js';
import { redact } from '../privacy/redact.js';
import type { Clock } from '../simulation/session-service.js';
import type { PrivacyRepository, SessionRecord, SessionRepository, TenantContext } from '../store/types.js';

export interface TranscriptServiceDeps {
  repo: SessionRepository & PrivacyRepository;
  clock: Clock;
  logger: Logger;
}

export interface TurnToRecord {
  turnId: string;
  speaker: 'trainee' | 'npc';
  characterId?: string;
  text: string;
}

type SessionRef = Pick<SessionRecord, 'id' | 'correlationId'>;

/**
 * The only writer of transcript text (R7.1, R7.8, AC2.5).
 * - Reads the session's consent from the store before every write; nothing is written unless
 *   it is `granted`. A stale session object held by a caller cannot bypass this.
 * - Redacts every line before it reaches the store.
 * - A storage failure is logged and never breaks the call.
 */
export class TranscriptService {
  constructor(private readonly deps: TranscriptServiceDeps) {}

  private log(session: SessionRef): Logger {
    return this.deps.logger.child({ correlationId: session.correlationId, sessionId: session.id });
  }

  private async consented(ctx: TenantContext, sessionId: string): Promise<boolean> {
    return (await this.deps.repo.findById(ctx, sessionId))?.consentStatus === 'granted';
  }

  /** Returns true if the turns were stored. */
  async record(ctx: TenantContext, session: SessionRef, turns: readonly TurnToRecord[]): Promise<boolean> {
    try {
      if (!(await this.consented(ctx, session.id))) return false;
      const at = this.deps.clock.now().toISOString();
      let redactions = 0;
      for (const t of turns) {
        const r = redact(t.text);
        redactions += r.counts.email + r.counts.phone + r.counts.number + r.counts.name;
        await this.deps.repo.appendTranscript(ctx, {
          sessionId: session.id,
          turnId: t.turnId,
          speaker: t.speaker,
          characterId: t.characterId,
          text: r.text,
          at,
        });
      }
      if (redactions > 0) this.log(session).debug({ redactions }, 'transcript redactions applied');
      return true;
    } catch (err) {
      this.log(session).error({ err }, 'transcript write failed');
      return false;
    }
  }

  /** Stored turns as prompt history, for resuming after a restart. Redacted text only. */
  async history(ctx: TenantContext, session: SessionRef): Promise<HistoryTurn[]> {
    try {
      const turns = await this.deps.repo.listTranscript(ctx, session.id);
      return turns.map((t) =>
        t.characterId === undefined ? { speaker: t.speaker, text: t.text } : { speaker: t.speaker, text: t.text, characterId: t.characterId },
      );
    } catch (err) {
      this.log(session).error({ err }, 'transcript read failed');
      return [];
    }
  }

  /** Stores the summary of a long session, under the same consent and retention as transcripts. */
  async saveSummary(ctx: TenantContext, session: SessionRef, summary: string): Promise<boolean> {
    try {
      if (!(await this.consented(ctx, session.id))) return false;
      await this.deps.repo.saveSummary(ctx, { sessionId: session.id, summary, at: this.deps.clock.now().toISOString() });
      return true;
    } catch (err) {
      this.log(session).error({ err }, 'summary write failed');
      return false;
    }
  }
}
