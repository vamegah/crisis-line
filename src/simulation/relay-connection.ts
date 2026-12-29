import type { Logger } from 'pino';
import { assessUtterance } from '../safety/detect.js';
import { EMERGENCY_MESSAGE, STOP_MESSAGE } from '../safety/notices.js';
import type { SessionRecord, TenantContext } from '../store/types.js';
import { parseInbound, serializeOutbound, type OutboundMessage, type PromptMessage } from '../voice/messages.js';
import type { ScenarioService } from './scenario-service.js';
import type { SessionService, Timers } from './session-service.js';

/** Abstraction over the WebSocket so the protocol logic is testable without a socket. */
export interface RelayTransport {
  send(serialized: string): void;
  close(code: number, reason: string): void;
}

/**
 * Produces the reply text for a completed caller turn.
 * Phase 1 uses a placeholder. Phase 3 replaces it with the NPC dialogue engine.
 */
export interface TurnResponder {
  respond(input: { sessionId: string; voicePrompt: string }): Promise<string>;
}

/** Placeholder: confirms what was heard so the voice loop can be verified end to end. */
export const placeholderResponder: TurnResponder = {
  respond({ voicePrompt }) {
    const heard = voicePrompt.trim();
    return Promise.resolve(
      heard.length === 0
        ? 'Sorry, I did not catch that. Could you say it again?'
        : `I heard you say: ${heard}. The character simulation is not connected yet.`,
    );
  },
};

export interface RelayConnectionDeps {
  tenant: TenantContext;
  sessions: SessionService;
  scenarios: ScenarioService;
  responder: TurnResponder;
  transport: RelayTransport;
  logger: Logger;
  timers: Timers;
  applicationReconnect: boolean;
  /** Delay between speaking a stop or safety message and ending the Relay session. */
  safetyEndDelayMs: number;
}

/** Handles one Conversation Relay WebSocket connection. */
export class RelayConnection {
  private session: SessionRecord | undefined;
  private log: Logger;
  private closed = false;
  private endRequested = false;
  /** Set once a stop phrase or emergency indicator ends the fiction. */
  private stoppedMessage: string | undefined;
  private endTimer: unknown;

  constructor(private readonly deps: RelayConnectionDeps) {
    this.log = deps.logger;
  }

  get currentSessionId(): string | undefined {
    return this.session?.id;
  }

  async handleRaw(raw: string): Promise<void> {
    const parsed = parseInbound(raw);
    if (!parsed.ok) {
      // Never log the raw payload: it may contain caller speech or phone numbers.
      this.log.warn({ reason: parsed.reason, type: parsed.type }, 'ignored inbound relay message');
      return;
    }
    const msg = parsed.message;

    if (msg.type === 'setup') {
      await this.onSetup(msg.callSid, msg.sessionId, msg.connectionType === 'reconnect', msg.customParameters);
      return;
    }
    if (this.session === undefined) {
      this.log.warn({ type: msg.type }, 'relay message before setup ignored');
      return;
    }

    switch (msg.type) {
      case 'prompt':
        await this.onPrompt(this.session, msg);
        return;
      case 'interrupt':
        this.log.info({ durationUntilInterruptMs: msg.durationUntilInterruptMs }, 'caller interrupted playback');
        return;
      case 'dtmf':
        // Digits may later carry a trainee PIN; log only that one arrived.
        this.log.info('dtmf digit received');
        return;
      case 'info':
        this.log.debug({ name: msg.name }, 'relay info message');
        return;
      case 'error':
        this.log.warn({ description: msg.description }, 'relay reported an error');
        return;
    }
  }

  private async onSetup(
    callSid: string,
    relaySessionId: string,
    reconnect: boolean,
    customParameters: Record<string, string> | undefined,
  ): Promise<void> {
    const result = await this.deps.sessions.attachConnection(this.deps.tenant, {
      callSid,
      relaySessionId,
      reconnect,
    });
    if (!result) {
      this.log.warn('setup for a session that already ended; closing connection');
      this.closeTransport(1000, 'session ended');
      return;
    }
    const { session } = result;
    this.session = session;
    this.log = this.deps.logger.child({ correlationId: session.correlationId, sessionId: session.id });

    const claimed = customParameters?.correlationId;
    if (claimed !== undefined && claimed !== session.correlationId) {
      this.log.warn('setup correlationId parameter does not match the session');
    }
    this.log.info(
      { resumed: result.resumed, duplicate: result.duplicate, connectionCount: session.connectionCount },
      'relay connection attached',
    );
  }

  private async onPrompt(session: SessionRecord, msg: PromptMessage): Promise<void> {
    if (msg.last !== true) return;
    if (this.stoppedMessage !== undefined) {
      // The fiction is over. Repeat the stop or safety message; never resume the character.
      this.send({ type: 'text', token: this.stoppedMessage, last: true, interruptible: false });
      return;
    }
    if (this.endRequested) return;

    // Log length only. Transcripts are not persisted before consent (decision Q5).
    this.log.info({ promptChars: msg.voicePrompt.length }, 'caller turn received');

    // Safety runs first and deterministically. No model or scenario call happens for these turns.
    const safety = assessUtterance(msg.voicePrompt);
    if (safety.kind === 'emergency') {
      this.log.warn({ matched: safety.matched }, 'emergency indicator: stopping simulation');
      await this.stopFiction(session, 'SAFETY_STOPPED', 'emergency_indicator', EMERGENCY_MESSAGE);
      return;
    }
    if (safety.kind === 'stop') {
      this.log.info({ matched: safety.matched }, 'stop phrase: ending simulation');
      await this.stopFiction(session, 'STOPPED_BY_TRAINEE', 'stop_phrase', STOP_MESSAGE);
      return;
    }

    // Signals stay empty until the deterministic detectors (Phase 6) and validated model
    // observations (Phase 3) exist. The turn is still counted and timeline-recorded.
    await this.applyScenario(session, { type: 'trainee_turn', signals: [] });
    const reply = await this.deps.responder.respond({ sessionId: session.id, voicePrompt: msg.voicePrompt });
    this.send({ type: 'text', token: reply, last: true });
    await this.applyScenario(session, { type: 'npc_turn' });
  }

  /** Scenario failures are logged and never break the call. */
  private async applyScenario(
    session: SessionRecord,
    body: Parameters<ScenarioService['apply']>[2],
  ): Promise<void> {
    try {
      await this.deps.scenarios.apply(this.deps.tenant, session, body);
    } catch (err) {
      this.log.error({ err, eventType: body.type }, 'scenario event failed');
    }
  }

  private async stopFiction(
    session: SessionRecord,
    status: 'STOPPED_BY_TRAINEE' | 'SAFETY_STOPPED',
    reason: string,
    message: string,
  ): Promise<void> {
    this.stoppedMessage = message;
    this.send({ type: 'text', token: message, last: true, interruptible: false });
    await this.deps.sessions.stop(this.deps.tenant, session.id, status, reason);
    // UNVERIFIED: whether an immediate `end` would cut off TTS playback. Wait before ending.
    this.endTimer = this.deps.timers.setTimeout(() => {
      this.endTimer = undefined;
      this.endSession(reason).catch((err: unknown) => {
        this.log.error({ err }, 'failed to end session after stop');
      });
    }, this.deps.safetyEndDelayMs);
  }

  /** Sends an outbound message after schema validation. Invalid messages are never sent. */
  send(message: OutboundMessage): void {
    if (this.closed) return;
    this.deps.transport.send(serializeOutbound(message));
  }

  /** Ends the Conversation Relay session and returns control to Twilio. */
  async endSession(reason: string, handoffData?: string): Promise<void> {
    this.endRequested = true;
    this.send(handoffData === undefined ? { type: 'end' } : { type: 'end', handoffData });
    if (this.session !== undefined) {
      await this.deps.sessions.end(this.deps.tenant, this.session.id, reason);
    }
  }

  /** Called when the socket closes for any reason. */
  async onClose(code: number): Promise<void> {
    this.closed = true;
    if (this.endTimer !== undefined) {
      this.deps.timers.clearTimeout(this.endTimer);
      this.endTimer = undefined;
    }
    if (this.session === undefined) return;
    const expectedEnd = this.endRequested || code === 1000;
    await this.deps.sessions.connectionClosed(this.deps.tenant, this.session.id, {
      reconnectExpected: this.deps.applicationReconnect && !expectedEnd,
      reason: expectedEnd ? 'ws_closed' : `ws_dropped_${String(code)}`,
    });
    this.log.info({ code }, 'relay connection closed');
  }

  private closeTransport(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.deps.transport.close(code, reason);
  }
}
