import type { Logger } from 'pino';
import { assessUtterance } from '../safety/detect.js';
import { EMERGENCY_MESSAGE, STOP_MESSAGE } from '../safety/notices.js';
import type { SessionRecord, TenantContext } from '../store/types.js';
import { parseInbound, serializeOutbound, type OutboundMessage, type PromptMessage } from '../voice/messages.js';
import type { DialogueService } from './dialogue-service.js';
import type { SessionService, Timers } from './session-service.js';

/** Abstraction over the WebSocket so the protocol logic is testable without a socket. */
export interface RelayTransport {
  send(serialized: string): void;
  close(code: number, reason: string): void;
}

export interface RelayConnectionDeps {
  tenant: TenantContext;
  sessions: SessionService;
  dialogue: DialogueService;
  transport: RelayTransport;
  logger: Logger;
  timers: Timers;
  applicationReconnect: boolean;
  /** Delay between a final message (stop, safety, closing) and ending the Relay session. */
  safetyEndDelayMs: number;
  /** Caller silence before the character prompts them. 0 disables silence handling. */
  silenceTimeoutMs: number;
  /** Silence prompts before the call ends. */
  silenceMaxPrompts: number;
}

/** Handles one Conversation Relay WebSocket connection. */
export class RelayConnection {
  private session: SessionRecord | undefined;
  private log: Logger;
  private closed = false;
  private endRequested = false;
  /** Set once the fiction is over; later caller speech hears this again. */
  private stoppedMessage: string | undefined;
  private endTimer: unknown;
  private silenceTimer: unknown;
  private silencePrompts = 0;
  /** Serializes silence prompts with message handling. */
  private chain: Promise<void> = Promise.resolve();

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
        this.cancelSilence();
        this.deps.dialogue.noteInterrupted(this.session.id, msg.utteranceUntilInterrupt);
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
    const result = await this.deps.sessions.attachConnection(this.deps.tenant, { callSid, relaySessionId, reconnect });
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
    this.cancelSilence();
    this.silencePrompts = 0;
    if (this.stoppedMessage !== undefined) {
      // The fiction is over. Repeat the final message; never resume the character.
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
      await this.deps.sessions.stop(this.deps.tenant, session.id, 'SAFETY_STOPPED', 'emergency_indicator');
      this.finish(EMERGENCY_MESSAGE, 'emergency_indicator');
      return;
    }
    if (safety.kind === 'stop') {
      this.log.info({ matched: safety.matched }, 'stop phrase: ending simulation');
      await this.deps.sessions.stop(this.deps.tenant, session.id, 'STOPPED_BY_TRAINEE', 'stop_phrase');
      this.finish(STOP_MESSAGE, 'stop_phrase');
      return;
    }

    let result;
    try {
      result = await this.deps.dialogue.handleTurn(this.deps.tenant, session, msg.voicePrompt);
    } catch (err) {
      // Engine or store failure: keep the call alive with a neutral line rather than silence.
      this.log.error({ err }, 'dialogue turn failed');
      this.send({ type: 'text', token: 'Sorry, give me a second. Say that again?', last: true });
      this.armSilence();
      return;
    }
    this.log.info({ kind: result.kind, endReason: result.endReason }, 'npc turn');
    if (result.endReason !== undefined) {
      this.finish(result.speech, result.endReason);
      return;
    }
    this.send({ type: 'text', token: result.speech, last: true });
    this.armSilence();
  }

  /** Speaks a final message, then ends the Relay session after a delay. */
  private finish(message: string, reason: string): void {
    this.stoppedMessage = message;
    this.send({ type: 'text', token: message, last: true, interruptible: false });
    // UNVERIFIED: whether an immediate `end` would cut off TTS playback. Wait before ending.
    this.endTimer = this.deps.timers.setTimeout(() => {
      this.endTimer = undefined;
      this.endSession(reason).catch((err: unknown) => {
        this.log.error({ err }, 'failed to end session');
      });
    }, this.deps.safetyEndDelayMs);
  }

  private armSilence(): void {
    if (this.deps.silenceTimeoutMs <= 0 || this.closed) return;
    this.cancelSilence();
    this.silenceTimer = this.deps.timers.setTimeout(() => {
      this.silenceTimer = undefined;
      this.chain = this.chain.then(() => this.onSilence()).catch((err: unknown) => {
        this.log.error({ err }, 'silence handling failed');
      });
    }, this.deps.silenceTimeoutMs);
  }

  private cancelSilence(): void {
    if (this.silenceTimer !== undefined) {
      this.deps.timers.clearTimeout(this.silenceTimer);
      this.silenceTimer = undefined;
    }
  }

  private async onSilence(): Promise<void> {
    const session = this.session;
    if (!session || this.closed || this.stoppedMessage !== undefined || this.endRequested) return;
    if (this.silencePrompts >= this.deps.silenceMaxPrompts) {
      this.log.info('caller silent; ending call');
      this.finish('It sounds like you have stepped away. Ending the simulation now. Goodbye.', 'silence_timeout');
      return;
    }
    const line = await this.deps.dialogue.silenceLine(this.deps.tenant, session, this.silencePrompts);
    this.silencePrompts += 1;
    this.send({ type: 'text', token: line, last: true });
    this.armSilence();
  }

  /** Sends an outbound message after schema validation. Invalid messages are never sent. */
  send(message: OutboundMessage): void {
    if (this.closed) return;
    this.deps.transport.send(serializeOutbound(message));
  }

  /** Ends the Conversation Relay session and returns control to Twilio. */
  async endSession(reason: string, handoffData?: string): Promise<void> {
    this.endRequested = true;
    this.cancelSilence();
    this.send(handoffData === undefined ? { type: 'end' } : { type: 'end', handoffData });
    if (this.session !== undefined) {
      await this.deps.sessions.end(this.deps.tenant, this.session.id, reason);
      this.deps.dialogue.endSession(this.session.id);
    }
  }

  /** Called when the socket closes for any reason. */
  async onClose(code: number): Promise<void> {
    this.closed = true;
    this.cancelSilence();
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
    if (expectedEnd) this.deps.dialogue.endSession(this.session.id);
    this.log.info({ code }, 'relay connection closed');
  }

  private closeTransport(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.deps.transport.close(code, reason);
  }
}
