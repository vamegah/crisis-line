import type { Logger } from 'pino';
import type { TenantContext } from '../store/types.js';
import { parseInbound, serializeOutbound, type OutboundMessage, type PromptMessage } from '../voice/messages.js';
import type { SessionService } from './session-service.js';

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

/** Phase 1 placeholder: confirms what was heard so the voice loop can be verified end to end. */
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
  responder: TurnResponder;
  transport: RelayTransport;
  logger: Logger;
  applicationReconnect: boolean;
}

/** Handles one Conversation Relay WebSocket connection. */
export class RelayConnection {
  private sessionId: string | undefined;
  private log: Logger;
  private closed = false;
  private endRequested = false;

  constructor(private readonly deps: RelayConnectionDeps) {
    this.log = deps.logger;
  }

  get currentSessionId(): string | undefined {
    return this.sessionId;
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
    if (this.sessionId === undefined) {
      this.log.warn({ type: msg.type }, 'relay message before setup ignored');
      return;
    }

    switch (msg.type) {
      case 'prompt':
        await this.onPrompt(msg);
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
    this.sessionId = session.id;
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

  private async onPrompt(msg: PromptMessage): Promise<void> {
    if (msg.last !== true || this.endRequested) return;
    const sessionId = this.sessionId;
    if (sessionId === undefined) return;
    // Log length only. Transcripts are not persisted before consent (decision Q5).
    this.log.info({ promptChars: msg.voicePrompt.length }, 'caller turn received');
    const reply = await this.deps.responder.respond({ sessionId, voicePrompt: msg.voicePrompt });
    this.send({ type: 'text', token: reply, last: true });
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
    if (this.sessionId !== undefined) {
      await this.deps.sessions.end(this.deps.tenant, this.sessionId, reason);
    }
  }

  /** Called when the socket closes for any reason. */
  async onClose(code: number): Promise<void> {
    this.closed = true;
    if (this.sessionId === undefined) return;
    const expectedEnd = this.endRequested || code === 1000;
    await this.deps.sessions.connectionClosed(this.deps.tenant, this.sessionId, {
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
