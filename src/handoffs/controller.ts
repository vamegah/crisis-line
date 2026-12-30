import type { Logger } from 'pino';
import { z } from 'zod';
import { pickLine, type Persona, type PersonaRegistry } from '../characters/persona.js';
import type { ConversationMemory } from '../memory/conversation.js';
import type { TranscriptService } from '../memory/transcript.js';
import type { ScenarioService } from '../simulation/scenario-service.js';
import type { SessionService, Timers } from '../simulation/session-service.js';
import type { SessionRecord, TenantContext } from '../store/types.js';

/**
 * Orchestrates character handoffs (R6, design.md section 8). The scenario engine decides whether
 * a handoff is allowed; this controller runs the call-level steps:
 *   1. speak the bridge line, 2. session -> HANDOFF_PENDING, 3. send Relay `end` with
 *   handoffData, 4. Twilio calls the <Connect action> URL, 5. complete the handoff in the engine
 *   and return TwiML for the next character, 6. the new Relay session attaches -> ACTIVE.
 * A timeout ends a handoff that never completes.
 */

export const HandoffDataSchema = z.strictObject({ v: z.literal(1), kind: z.literal('handoff'), handoffId: z.string().min(1) });
export type HandoffData = z.infer<typeof HandoffDataSchema>;

/** Spoken when a handoff fails after the first character has already left. Out of character. */
export const HANDOFF_FAILED_MESSAGE =
  'Sorry, the training simulator could not connect the next character. The call will end now. Please try again later.';

export type HandoffRequestResult =
  | { kind: 'authorized'; handoffId: string; to: string; bridgeLine: string; handoffData: string }
  | { kind: 'refused'; line: string };

export type ConnectEndedResult =
  | { kind: 'connect'; session: SessionRecord; persona: Persona; greeting: string }
  | { kind: 'hangup'; message?: string };

export interface HandoffControllerDeps {
  scenarios: ScenarioService;
  sessions: SessionService;
  personas: PersonaRegistry;
  memory: ConversationMemory;
  transcripts: TranscriptService;
  timers: Timers;
  logger: Logger;
  timeoutMs: number;
}

export class HandoffController {
  private readonly timers = new Map<string, unknown>();

  constructor(private readonly deps: HandoffControllerDeps) {}

  private persona(session: SessionRecord, characterId: string): Persona {
    const p = this.deps.personas.get(session.scenarioId, session.scenarioVersion, characterId);
    if (!p) throw new Error(`no persona for ${characterId}`);
    return p;
  }

  /** The trainee asked for someone else. Records the turn and asks the engine. */
  async request(ctx: TenantContext, session: SessionRecord, utterance: string): Promise<HandoffRequestResult> {
    const { scenarios, memory } = this.deps;
    const log = this.deps.logger.child({ correlationId: session.correlationId, sessionId: session.id });
    const before = await scenarios.apply(ctx, session, { type: 'trainee_turn', signals: ['requested-supervisor'] });
    const from = before.state.activeCharacter;
    const fromPersona = this.persona(session, from);
    const r = await scenarios.apply(ctx, session, { type: 'handoff_requested', reason: 'trainee asked for someone in charge' });
    const authorized = r.records.find((x) => x.kind === 'handoff_authorized');

    const line =
      authorized?.kind === 'handoff_authorized'
        ? fromPersona.handoff.bridgeLine
        : pickLine(fromPersona.handoff.refusalLines, r.state.npcTurns, memory.lastNpcLine(session.id));
    const npc = await scenarios.apply(ctx, session, { type: 'npc_turn' });
    memory.append(session.id, { speaker: 'trainee', text: utterance });
    memory.append(session.id, { speaker: 'npc', text: line, characterId: from });
    await this.deps.transcripts.record(ctx, session, [
      { turnId: `T${String(before.state.lastSeq)}`, speaker: 'trainee', text: utterance },
      { turnId: `N${String(npc.state.lastSeq)}`, speaker: 'npc', characterId: from, text: line },
    ]);

    if (authorized?.kind !== 'handoff_authorized') {
      const rejected = r.records.find((x) => x.kind === 'handoff_rejected');
      log.info({ rejected }, 'handoff refused');
      return { kind: 'refused', line };
    }
    const data: HandoffData = { v: 1, kind: 'handoff', handoffId: authorized.handoffId };
    log.info({ handoffId: authorized.handoffId, from, to: authorized.to }, 'handoff authorized');
    return { kind: 'authorized', handoffId: authorized.handoffId, to: authorized.to, bridgeLine: line, handoffData: JSON.stringify(data) };
  }

  /** Starts the timeout once the Relay `end` has been sent. */
  armTimeout(ctx: TenantContext, session: Pick<SessionRecord, 'id' | 'correlationId'>, handoffId: string): void {
    const sessionId = session.id;
    this.cancel(sessionId);
    const handle = this.deps.timers.setTimeout(() => {
      this.timers.delete(sessionId);
      this.expire(ctx, sessionId, handoffId).catch((err: unknown) => {
        this.deps.logger.error({ err, correlationId: session.correlationId, sessionId }, 'handoff timeout handling failed');
      });
    }, this.deps.timeoutMs);
    this.timers.set(sessionId, handle);
  }

  /** The next character's Relay session attached. */
  connected(sessionId: string): void {
    this.cancel(sessionId);
  }

  hasPendingTimer(sessionId: string): boolean {
    return this.timers.has(sessionId);
  }

  /** Handles Twilio's <Connect action> callback. */
  async onConnectEnded(
    ctx: TenantContext,
    input: { callSid: string; sessionStatus: string | undefined; handoffData: string | undefined },
  ): Promise<ConnectEndedResult> {
    const session = await this.deps.sessions.findByCallSid(ctx, input.callSid);
    if (!session) return { kind: 'hangup' };
    const { state } = await this.deps.scenarios.load(ctx, session);
    const pending = state.pendingHandoff;
    const log = this.deps.logger.child({ correlationId: session.correlationId, sessionId: session.id });

    if (session.status !== 'HANDOFF_PENDING' || !pending) {
      // Not a handoff: the call or the simulation ended. End the session if still open.
      await this.deps.sessions.end(ctx, session.id, `connect_${input.sessionStatus ?? 'unknown'}`);
      this.deps.memory.clear(session.id);
      return { kind: 'hangup' };
    }

    let data: HandoffData | undefined;
    try {
      const parsed = HandoffDataSchema.safeParse(JSON.parse(input.handoffData ?? ''));
      data = parsed.success ? parsed.data : undefined;
    } catch {
      data = undefined;
    }

    if (input.sessionStatus !== 'ended' || data?.handoffId !== pending.handoffId) {
      log.warn({ sessionStatus: input.sessionStatus, matched: data?.handoffId === pending.handoffId }, 'handoff failed');
      await this.fail(ctx, session, pending.handoffId, `connect_${input.sessionStatus ?? 'unknown'}`);
      return { kind: 'hangup', message: HANDOFF_FAILED_MESSAGE };
    }

    const done = await this.deps.scenarios.apply(ctx, session, { type: 'handoff_completed', handoffId: pending.handoffId });
    const persona = this.persona(session, pending.to);
    this.deps.memory.append(session.id, { speaker: 'npc', text: persona.handoff.greeting, characterId: pending.to });
    // The greeting is spoken by TwiML, not counted as an engine turn; `G<seq>` marks it.
    await this.deps.transcripts.record(ctx, session, [
      { turnId: `G${String(done.state.lastSeq)}`, speaker: 'npc', characterId: pending.to, text: persona.handoff.greeting },
    ]);
    // Keep waiting for the new Relay session to attach.
    this.armTimeout(ctx, session, pending.handoffId);
    log.info({ handoffId: pending.handoffId, to: pending.to }, 'handoff completed; connecting next character');
    return { kind: 'connect', session, persona, greeting: persona.handoff.greeting };
  }

  private async expire(ctx: TenantContext, sessionId: string, handoffId: string): Promise<void> {
    const session = await this.deps.sessions.findById(ctx, sessionId);
    if (session?.status !== 'HANDOFF_PENDING') return;
    this.deps.logger.warn({ correlationId: session.correlationId, sessionId, handoffId }, 'handoff timed out');
    await this.fail(ctx, session, handoffId, 'timeout');
  }

  private async fail(ctx: TenantContext, session: SessionRecord, handoffId: string, reason: string): Promise<void> {
    this.cancel(session.id);
    const { state } = await this.deps.scenarios.load(ctx, session);
    if (state.pendingHandoff?.handoffId === handoffId) {
      await this.deps.scenarios.apply(ctx, session, { type: 'handoff_failed', handoffId, reason });
    }
    await this.deps.sessions.end(ctx, session.id, reason === 'timeout' ? 'handoff_timeout' : 'handoff_failed');
    this.deps.memory.clear(session.id);
  }

  private cancel(sessionId: string): void {
    const h = this.timers.get(sessionId);
    if (h !== undefined) {
      this.deps.timers.clearTimeout(h);
      this.timers.delete(sessionId);
    }
  }
}
