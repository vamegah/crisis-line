import type { Logger } from 'pino';
import { assessUtterance } from '../safety/detect.js';
import { classifyConsentDigit, classifyConsentSpeech, type ConsentAnswer } from '../consent/consent.js';
import type { ConsentService } from '../consent/service.js';
import { systemMonotonic, type Metrics, type Monotonic } from '../observability/metrics.js';
import { CONSENT_DECLINED_MESSAGE, EMERGENCY_MESSAGE, MAX_DURATION_MESSAGE, STOP_MESSAGE } from '../safety/notices.js';
import type { SessionRecord, TenantContext } from '../store/types.js';
import { parseInbound, serializeOutbound, type OutboundMessage, type PromptMessage } from '../voice/messages.js';
import type { HandoffController } from '../handoffs/controller.js';
import type { DialogueService } from './dialogue-service.js';
import type { Clock, SessionService, Timers } from './session-service.js';

/** Abstraction over the WebSocket so the protocol logic is testable without a socket. */
export interface RelayTransport {
  send(serialized: string): void;
  close(code: number, reason: string): void;
}

export interface RelayConnectionDeps {
  /**
   * G10: a fixed tenant, or a resolver that finds the call's tenant from the CallSid in the
   * `setup` message (from the session created by the signed voice webhook, never from a
   * message field). A setup for an unknown call closes the connection.
   */
  tenant: TenantContext | ((callSid: string) => Promise<TenantContext | undefined>);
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
  handoffs: HandoffController;
  /** Delay between the bridge line and the Relay `end` that starts a handoff. */
  handoffEndDelayMs: number;
  /**
   * Asks for transcript consent before the first character turn. When absent no question is
   * asked, the session stays `pending`, and TranscriptService saves nothing.
   */
  consent?: ConsentService;
  metrics?: Metrics;
  monotonic?: Monotonic;
  /** Correlation ID for log lines before `setup` names the session. */
  connectionId?: string;
  /** Ends the call this long after the session was created. 0 or unset disables it. Needs `clock`. */
  maxCallDurationMs?: number;
  clock?: Clock;
}

/** Handles one Conversation Relay WebSocket connection. */
export class RelayConnection {
  private session: SessionRecord | undefined;
  private log: Logger;
  private closed = false;
  private endRequested = false;
  /** Set once the fiction is over; later caller speech hears this again. */
  private stoppedMessage: string | undefined;
  private handoffStarted = false;
  private turnStart: number | undefined;
  private turnKind = 'other';
  private turnCharacter: string | undefined;
  private maxDurationTimer: unknown;
  private readonly monotonic: Monotonic;
  /** True until the caller answers the transcript consent question (AC2.5). */
  private consentPending = false;
  private pendingHandoffId: string | undefined;
  private endTimer: unknown;
  private silenceTimer: unknown;
  private silencePrompts = 0;
  /** Serializes silence prompts with message handling. */
  private chain: Promise<void> = Promise.resolve();
  /** Cancels the model request of the turn in progress (streaming, decision 0016). */
  private turnAbort: AbortController | undefined;

  private tenantCtx: TenantContext | undefined;

  constructor(private readonly deps: RelayConnectionDeps) {
    this.log = deps.connectionId === undefined ? deps.logger : deps.logger.child({ correlationId: deps.connectionId });
    this.monotonic = deps.monotonic ?? systemMonotonic;
    if (typeof deps.tenant !== 'function') this.tenantCtx = deps.tenant;
  }

  /** The call's tenant. Set before any session is attached, so every use below has it. */
  private get tenant(): TenantContext {
    if (!this.tenantCtx) throw new Error('relay connection used before its tenant was resolved');
    return this.tenantCtx;
  }

  get currentSessionId(): string | undefined {
    return this.session?.id;
  }

  /**
   * Called for every message as soon as it arrives, before the in-order queue (decision 0016).
   * Messages are otherwise handled one at a time, so an `interrupt` would wait for the whole
   * reply; here it cancels the model request at once. The queued copy then records what the
   * caller heard, as before.
   */
  preview(raw: string): void {
    if (this.turnAbort === undefined) return;
    const parsed = parseInbound(raw);
    if (parsed.ok && parsed.message.type === 'interrupt') this.turnAbort.abort();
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
        this.deps.metrics?.increment('interruptions');
        this.log.info({ durationUntilInterruptMs: msg.durationUntilInterruptMs }, 'caller interrupted playback');
        return;
      case 'dtmf':
        // Never log the digit: digits may later carry a trainee PIN.
        this.log.info('dtmf digit received');
        if (this.consentPending && this.stoppedMessage === undefined && !this.endRequested) {
          await this.onConsentAnswer(this.session, 'dtmf', classifyConsentDigit(msg.digit));
        }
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
    if (typeof this.deps.tenant === 'function' && this.tenantCtx === undefined) {
      this.tenantCtx = await this.deps.tenant(callSid);
      if (!this.tenantCtx) {
        this.log.warn('setup for an unknown call; closing connection');
        this.closeTransport(1008, 'unknown call');
        return;
      }
    }
    const result = await this.deps.sessions.attachConnection(this.tenant, { callSid, relaySessionId, reconnect });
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
    if (result.handoffConnected === true) this.deps.handoffs.connected(session.id);
    this.consentPending = this.deps.consent !== undefined && session.consentStatus === 'pending';
    this.armMaxDuration(session);
    this.log.info(
      { resumed: result.resumed, duplicate: result.duplicate, connectionCount: session.connectionCount },
      'relay connection attached',
    );
  }

  private async onPrompt(session: SessionRecord, msg: PromptMessage): Promise<void> {
    if (msg.last !== true) return;
    this.cancelSilence();
    this.silencePrompts = 0;
    if (this.endRequested) return;
    // Latency clock starts now; the first text reply for this turn stops it (AC10.2).
    this.turnStart = this.monotonic.now();
    this.turnKind = 'other';
    this.turnCharacter = undefined;

    // Log length only. Transcripts are not persisted before consent (decision Q5).
    this.log.info({ promptChars: msg.voicePrompt.length }, 'caller turn received');

    // Safety runs first and deterministically, even after a stop or during a handoff.
    // No model or scenario call happens for these turns.
    const safety = assessUtterance(msg.voicePrompt);
    if (safety.kind === 'emergency') {
      this.turnKind = 'safety';
      this.log.warn({ matched: safety.matched }, 'emergency indicator: stopping simulation');
      await this.deps.sessions.stop(this.tenant, session.id, 'SAFETY_STOPPED', 'emergency_indicator');
      this.finish(EMERGENCY_MESSAGE, 'emergency_indicator');
      return;
    }
    if (this.stoppedMessage !== undefined) {
      // The fiction is over or handing over. Repeat the final message; never resume the character.
      this.turnKind = 'stopped';
      this.send({ type: 'text', token: this.stoppedMessage, last: true, interruptible: false });
      return;
    }
    if (safety.kind === 'stop') {
      this.turnKind = 'safety';
      this.log.info({ matched: safety.matched }, 'stop phrase: ending simulation');
      await this.deps.sessions.stop(this.tenant, session.id, 'STOPPED_BY_TRAINEE', 'stop_phrase');
      this.finish(STOP_MESSAGE, 'stop_phrase');
      return;
    }
    if (this.consentPending) {
      // The first answer after the greeting is the consent answer, not a scenario turn.
      this.turnKind = 'consent';
      await this.onConsentAnswer(session, 'voice', classifyConsentSpeech(msg.voicePrompt));
      return;
    }

    let result;
    const abort = new AbortController();
    this.turnAbort = abort;
    let sentences = 0;
    try {
      // Streaming (decision 0016): each checked sentence is spoken while the model still writes.
      result = await this.deps.dialogue.streamTurn(
        this.tenant,
        session,
        msg.voicePrompt,
        {
          sentence: (text) => {
            if (sentences === 0) {
              this.turnKind = 'npc';
              this.turnCharacter = this.deps.dialogue.lastSpeaker(session.id);
            }
            // Tokens are not trimmed by Relay, so the space between sentences is sent explicitly.
            this.send({ type: 'text', token: sentences === 0 ? text : ` ${text}`, last: false });
            sentences += 1;
          },
        },
        abort.signal,
      );
    } catch (err) {
      // Engine or store failure: keep the call alive with a neutral line rather than silence.
      this.log.error({ err }, 'dialogue turn failed');
      this.turnKind = 'error';
      this.send({ type: 'text', token: sentences === 0 ? 'Sorry, give me a second. Say that again?' : '', last: true });
      this.armSilence();
      return;
    } finally {
      this.turnAbort = undefined;
    }
    this.log.info({ kind: result.kind, endReason: result.endReason, streamedSentences: sentences, stopped: result.streamed?.stopped }, 'npc turn');
    this.turnKind = result.kind;
    this.turnCharacter = this.deps.dialogue.lastSpeaker(session.id);
    if (result.kind === 'fallback' || result.kind === 'unavailable') this.deps.metrics?.increment('model_failures');
    if (result.streamed?.stopped !== undefined && result.streamed.stopped !== 'interrupted') this.deps.metrics?.increment('model_streams_stopped');
    if (result.endReason === 'scenario_completed') this.deps.metrics?.increment('scenarios_completed');
    if (result.streamed) {
      const tail = result.streamed.tail;
      if (result.endReason !== undefined) {
        this.finish(tail === '' ? result.speech : tail, result.endReason, tail === '' ? '' : ' ');
        return;
      }
      this.send({ type: 'text', token: tail === '' ? '' : ` ${tail}`, last: true });
      this.armSilence();
      return;
    }
    if (result.endReason !== undefined) {
      this.finish(result.speech, result.endReason);
      return;
    }
    if (result.handoff) {
      await this.startHandoff(session, result.speech, result.handoff);
      return;
    }
    this.send({ type: 'text', token: result.speech, last: true });
    this.armSilence();
  }

  /**
   * Speaks the bridge line, moves the session to HANDOFF_PENDING, and after a delay ends this
   * Relay session with handoffData. This connection never speaks again, so two characters
   * cannot talk over each other (AC6.4).
   */
  private async startHandoff(
    session: SessionRecord,
    bridgeLine: string,
    handoff: { handoffId: string; handoffData: string },
  ): Promise<void> {
    const started = await this.deps.sessions.beginHandoff(this.tenant, session.id, handoff.handoffId);
    if (!started) {
      this.log.warn('could not start handoff; session not active');
      return;
    }
    this.handoffStarted = true;
    this.pendingHandoffId = handoff.handoffId;
    this.stoppedMessage = bridgeLine;
    this.send({ type: 'text', token: bridgeLine, last: true, interruptible: false });
    this.endTimer = this.deps.timers.setTimeout(() => {
      this.endTimer = undefined;
      this.endRequested = true;
      this.send({ type: 'end', handoffData: handoff.handoffData });
      this.deps.handoffs.armTimeout(this.tenant, session, handoff.handoffId);
      this.log.info({ handoffId: handoff.handoffId }, 'relay session ended for handoff');
    }, this.deps.handoffEndDelayMs);
  }

  private async onConsentAnswer(session: SessionRecord, method: 'dtmf' | 'voice', answer: ConsentAnswer): Promise<void> {
    const consent = this.deps.consent;
    if (!consent) return;
    try {
      const r = await consent.respond(this.tenant, session.id, { method, answer });
      if (r.status !== 'pending') this.consentPending = false;
      if (r.message !== undefined) this.send({ type: 'text', token: r.message, last: true });
    } catch (err) {
      // Consent could not be stored, so the session stays `pending` and nothing is saved.
      this.log.error({ err }, 'consent could not be recorded; continuing without saving');
      this.consentPending = false;
      this.send({ type: 'text', token: CONSENT_DECLINED_MESSAGE, last: true });
    }
    if (!this.consentPending) this.armSilence();
  }

  /**
   * Speaks a final message, then ends the Relay session after a delay. `separator` goes before
   * the message when it continues a streamed reply (decision 0016).
   */
  private finish(message: string, reason: string, separator = ''): void {
    // A later final message (for example an emergency after a stop) replaces any pending end.
    if (this.endTimer !== undefined) this.deps.timers.clearTimeout(this.endTimer);
    this.handoffStarted = false;
    this.stoppedMessage = message;
    this.send({ type: 'text', token: `${separator}${message}`, last: true, interruptible: false });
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
    const line = await this.deps.dialogue.silenceLine(this.tenant, session, this.silencePrompts);
    this.silencePrompts += 1;
    this.send({ type: 'text', token: line, last: true });
    this.armSilence();
  }

  /** Sends an outbound message after schema validation. Invalid messages are never sent. */
  send(message: OutboundMessage): void {
    if (this.closed) return;
    this.deps.transport.send(serializeOutbound(message));
    if (message.type === 'text' && this.turnStart !== undefined) {
      const ms = this.monotonic.now() - this.turnStart;
      this.turnStart = undefined;
      this.deps.metrics?.recordTurnLatency(this.turnKind, ms, this.turnCharacter);
      this.log.info({ kind: this.turnKind, characterId: this.turnCharacter, latencyMs: Math.round(ms * 100) / 100 }, 'turn latency');
    }
  }

  /**
   * Ends the call once it has lasted `maxCallDurationMs` since the session was created, across
   * reconnects and handoffs (toll-fraud and abuse limit, decision 0007).
   */
  private armMaxDuration(session: SessionRecord): void {
    const max = this.deps.maxCallDurationMs ?? 0;
    const clock = this.deps.clock;
    if (max <= 0 || !clock || this.maxDurationTimer !== undefined) return;
    const remaining = Math.max(0, max - (clock.now().getTime() - Date.parse(session.createdAt)));
    this.maxDurationTimer = this.deps.timers.setTimeout(() => {
      this.maxDurationTimer = undefined;
      this.chain = this.chain
        .then(() => {
          if (this.closed || this.endRequested || this.stoppedMessage !== undefined) return;
          this.log.info({ maxCallDurationMs: max }, 'maximum call duration reached; ending call');
          this.deps.metrics?.increment('calls_ended_max_duration');
          this.finish(MAX_DURATION_MESSAGE, 'max_duration');
        })
        .catch((err: unknown) => {
          this.log.error({ err }, 'max duration handling failed');
        });
    }, remaining);
  }

  /** Ends the Conversation Relay session and returns control to Twilio. */
  async endSession(reason: string, handoffData?: string): Promise<void> {
    this.endRequested = true;
    this.cancelSilence();
    this.send(handoffData === undefined ? { type: 'end' } : { type: 'end', handoffData });
    if (this.session !== undefined) {
      await this.deps.sessions.end(this.tenant, this.session.id, reason);
      this.deps.dialogue.endSession(this.session.id);
    }
  }

  /** Called when the socket closes for any reason. */
  async onClose(code: number): Promise<void> {
    this.closed = true;
    this.cancelSilence();
    if (this.maxDurationTimer !== undefined) {
      this.deps.timers.clearTimeout(this.maxDurationTimer);
      this.maxDurationTimer = undefined;
    }
    if (this.endTimer !== undefined) {
      this.deps.timers.clearTimeout(this.endTimer);
      this.endTimer = undefined;
    }
    if (this.session === undefined) return;
    if (this.handoffStarted && !this.endRequested && this.pendingHandoffId !== undefined) {
      // The socket closed before the handoff `end` was sent (for example the caller hung up).
      // The timeout ends the session if Twilio never reports back.
      this.deps.handoffs.armTimeout(this.tenant, this.session, this.pendingHandoffId);
    }
    const expectedEnd = this.endRequested || code === 1000;
    await this.deps.sessions.connectionClosed(this.tenant, this.session.id, {
      reconnectExpected: this.deps.applicationReconnect && !expectedEnd,
      reason: expectedEnd ? 'ws_closed' : `ws_dropped_${String(code)}`,
    });
    // During a handoff the memory must survive for the next character.
    if (expectedEnd && !this.handoffStarted) this.deps.dialogue.endSession(this.session.id);
    this.log.info({ code }, 'relay connection closed');
  }

  private closeTransport(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.deps.transport.close(code, reason);
  }
}
