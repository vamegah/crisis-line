import type { Logger } from 'pino';
import { generateWithTimeout } from '../adapters/model/types.js';
import type { DialogueInput, DialogueModel } from '../characters/dialogue-types.js';
import type { HandoffController } from '../handoffs/controller.js';
import { isHandoffRequest } from '../handoffs/request.js';
import { SpeechGate, validateModelTurn, validateTurnFields, type ValidTurnFields } from '../characters/output.js';
import { TurnStreamReader } from '../characters/stream-reader.js';
import type { ScenarioDefinition } from '../scenarios/schema.js';
import { pickLine, type Persona, type PersonaRegistry } from '../characters/persona.js';
import { buildDialogueInput } from '../characters/prompt.js';
import type { ConversationMemory } from '../memory/conversation.js';
import { buildSessionSummary } from '../memory/summary.js';
import type { TranscriptService } from '../memory/transcript.js';
import type { ScenarioState } from '../scenarios/engine.js';
import type { SessionRecord, TenantContext } from '../store/types.js';
import type { PastCallsService } from './past-calls-service.js';
import type { ScenarioService } from './scenario-service.js';
import { classifyUtterance } from './utterance.js';

/** Out of character on purpose: the caller must know the simulation itself failed. */
export const MODEL_UNAVAILABLE_MESSAGE =
  'Sorry, the training simulator has a technical problem and needs to end this call. Please try again later.';

export interface TurnResult {
  speech: string;
  kind: 'npc' | 'fallback' | 'clarify' | 'repeat' | 'closing' | 'unavailable' | 'handoff' | 'handoff_refused';
  /** When set, the caller hears `speech` and then the session ends with this reason. */
  endReason?: 'scenario_completed' | 'model_unavailable';
  /** When set, the caller hears `speech` (the bridge line) and the call moves to another character. */
  handoff?: { handoffId: string; handoffData: string };
  /**
   * Streaming (decision 0016): `speech` was already sent sentence by sentence. The caller sends
   * `tail` (empty, or the closing line) to end the reply. `stopped` names why it ended early.
   */
  streamed?: { tail: string; stopped: string | undefined };
}

/** Receives each checked sentence of a streamed reply. */
export interface TurnSink {
  sentence(text: string): void;
}

interface PreparedTurn {
  def: ScenarioDefinition;
  state: ScenarioState;
  persona: Persona;
  previous: string | undefined;
  log: Logger;
  input: DialogueInput;
}

type StreamOutcome =
  | { kind: 'whole'; raw: string }
  | { kind: 'failed'; reason: string; detail?: string }
  | { kind: 'spoken'; fields: ValidTurnFields; gate: SpeechGate; stop: string | undefined };

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'error');

export interface DialogueServiceDeps {
  scenarios: ScenarioService;
  personas: PersonaRegistry;
  model: DialogueModel;
  memory: ConversationMemory;
  logger: Logger;
  modelTimeoutMs: number;
  maxConsecutiveFailures: number;
  handoffs: HandoffController;
  transcripts: TranscriptService;
  /** DIALOGUE_STREAMING (decision 0016). Off unless set. */
  streaming?: boolean;
  /** MODEL_TURN_MAX_MS: longest a streamed reply may run. */
  modelTurnMaxMs?: number;
  /** PAST_CALL_MEMORY (decision 0017): set only when the feature is on. */
  pastCalls?: Pick<PastCallsService, 'load'>;
}

/**
 * Runs one NPC turn: deterministic shortcuts, model call, validation, engine events, fallback.
 * The engine decides what is true; the model only proposes speech and observations.
 */
export class DialogueService {
  private readonly failures = new Map<string, number>();
  private readonly speakers = new Map<string, string>();
  /** Past-call note per session, loaded on the first model turn (decision 0017). */
  private readonly pastCallNotes = new Map<string, string | undefined>();

  constructor(private readonly deps: DialogueServiceDeps) {}

  personaFor(session: SessionRecord, state: ScenarioState): Persona {
    const p = this.deps.personas.get(session.scenarioId, session.scenarioVersion, state.activeCharacter);
    if (!p) throw new Error(`no persona for ${state.activeCharacter}`);
    return p;
  }

  /** The persona that opens the call, used for the voice in TwiML. */
  async openingPersona(ctx: TenantContext, session: SessionRecord): Promise<Persona> {
    const { state } = await this.deps.scenarios.load(ctx, session);
    return this.personaFor(session, state);
  }

  /** The character who answered the most recent turn of a session (for per-character metrics). */
  lastSpeaker(sessionId: string): string | undefined {
    return this.speakers.get(sessionId);
  }

  async handleTurn(ctx: TenantContext, session: SessionRecord, utterance: string): Promise<TurnResult> {
    const prepared = await this.prepareTurn(ctx, session, utterance, false);
    if ('early' in prepared) return prepared.early;
    const turn = prepared.turn;
    let raw: string | undefined;
    try {
      raw = await generateWithTimeout(this.deps.model, turn.input, this.deps.modelTimeoutMs);
    } catch (err) {
      turn.log.warn({ err, model: this.deps.model.name }, 'dialogue model failed');
    }
    return this.completeWholeReply(ctx, session, utterance, turn, raw);
  }

  /**
   * Like handleTurn, but streams the reply (decision 0016): each sentence goes to `sink` as soon
   * as it has passed its checks. The fields before `speech` are checked before any sentence.
   * When the result has `streamed`, part of the line was already sent and the caller sends only
   * `streamed.tail` to close the reply. Falls back to handleTurn when streaming is off or the
   * model cannot stream. Aborting `signal` (caller interruption) stops the reply.
   */
  async streamTurn(
    ctx: TenantContext,
    session: SessionRecord,
    utterance: string,
    sink: TurnSink,
    signal: AbortSignal,
  ): Promise<TurnResult> {
    const model = this.deps.model;
    const stream = model.stream?.bind(model);
    if (this.deps.streaming !== true || stream === undefined) return this.handleTurn(ctx, session, utterance);
    const prepared = await this.prepareTurn(ctx, session, utterance, true);
    if ('early' in prepared) return prepared.early;
    const turn = prepared.turn;
    const outcome = await this.runStream(stream, turn, utterance, sink, signal);

    if (outcome.kind === 'whole') return this.completeWholeReply(ctx, session, utterance, turn, outcome.raw);
    if (outcome.kind === 'failed') {
      turn.log.warn({ reason: outcome.reason, detail: outcome.detail, model: model.name }, 'streamed model reply rejected before speaking');
      return this.fallback(ctx, session, utterance, turn);
    }

    this.failures.delete(session.id);
    const { fields, gate, stop } = outcome;
    if (stop !== undefined) turn.log.warn({ reason: stop, sentences: gate.sentences }, 'streamed reply stopped early');
    if (fields.rejectedObservations.length > 0) turn.log.info({ rejected: fields.rejectedObservations }, 'model observations rejected');
    // Declared facts and transitions count only for a complete reply; a fact stated in the
    // spoken part counts either way.
    const disclosures = new Set(gate.disclosures);
    if (stop === undefined) for (const id of fields.declared) if (!turn.state.disclosedFacts.includes(id)) disclosures.add(id);
    const after = await this.recordTurn(ctx, session, utterance, gate.spoken, fields.signals, {
      disclosures: [...disclosures],
      requestTransition: stop === undefined ? fields.requestTransition : undefined,
    });
    if (after.outcome) {
      const closing = turn.persona.closingLines[after.outcome.kind];
      return { speech: `${gate.spoken} ${closing}`, kind: 'closing', endReason: 'scenario_completed', streamed: { tail: closing, stopped: stop } };
    }
    return { speech: gate.spoken, kind: 'npc', streamed: { tail: '', stopped: stop } };
  }

  /** Loads the turn context and handles the deterministic shortcuts (no model call). */
  private async prepareTurn(
    ctx: TenantContext,
    session: SessionRecord,
    utterance: string,
    speechLast: boolean,
  ): Promise<{ early: TurnResult } | { turn: PreparedTurn }> {
    const { def, state } = await this.deps.scenarios.load(ctx, session);
    const persona = this.personaFor(session, state);
    this.speakers.set(session.id, persona.id);
    const memory = this.deps.memory;
    const log = this.deps.logger.child({ correlationId: session.correlationId, sessionId: session.id });
    await this.hydrate(ctx, session, state.npcTurns);
    const previous = memory.lastNpcLine(session.id);

    const kind = classifyUtterance(utterance);
    if (kind === 'unintelligible') {
      return { early: { speech: pickLine(persona.clarificationLines, state.npcTurns, previous), kind: 'clarify' } };
    }
    if (kind === 'repeat_request' || kind === 'slow_down_request') {
      // Repeat the last line exactly; it is not a new turn and changes no state.
      return {
        early:
          previous !== undefined
            ? { speech: previous, kind: 'repeat' }
            : { speech: pickLine(persona.clarificationLines, state.npcTurns), kind: 'clarify' },
      };
    }
    if (isHandoffRequest(utterance)) {
      // Deterministic: the engine decides; no model call for handoff requests.
      const h = await this.deps.handoffs.request(ctx, session, utterance);
      return {
        early:
          h.kind === 'authorized'
            ? { speech: h.bridgeLine, kind: 'handoff', handoff: { handoffId: h.handoffId, handoffData: h.handoffData } }
            : { speech: h.line, kind: 'handoff_refused' },
      };
    }

    let summary: string | undefined;
    if (memory.dropped(session.id) > 0) {
      summary = buildSessionSummary(def, state);
      await this.deps.transcripts.saveSummary(ctx, session, summary);
    }
    const pastCalls = await this.pastCallsNote(ctx, session, log);
    const input = buildDialogueInput(def, persona, state, memory.history(session.id), utterance, summary, {
      speechLast,
      ...(pastCalls === undefined ? {} : { pastCalls }),
    });
    return { turn: { def, state, persona, previous, log, input } };
  }

  /** Validates a complete reply and applies it, or speaks a fallback line. */
  private async completeWholeReply(
    ctx: TenantContext,
    session: SessionRecord,
    utterance: string,
    turn: PreparedTurn,
    raw: string | undefined,
  ): Promise<TurnResult> {
    const { def, state, persona, previous, log } = turn;
    const validated =
      raw === undefined
        ? undefined
        : validateModelTurn(raw, { def, persona, state, utterance, previousNpcLine: previous });

    if (!validated?.ok) {
      if (validated) log.warn({ reason: validated.reason, detail: validated.detail }, 'model output rejected');
      return this.fallback(ctx, session, utterance, turn);
    }

    this.failures.delete(session.id);
    if (validated.rejectedObservations.length > 0) {
      log.info({ rejected: validated.rejectedObservations }, 'model observations rejected');
    }
    const after = await this.recordTurn(ctx, session, utterance, validated.speech, validated.signals, {
      disclosures: validated.disclosures,
      requestTransition: validated.requestTransition,
    });

    if (after.outcome) {
      const closing = persona.closingLines[after.outcome.kind];
      return { speech: `${validated.speech} ${closing}`, kind: 'closing', endReason: 'scenario_completed' };
    }
    return { speech: validated.speech, kind: 'npc' };
  }

  /** A rejected or missing reply: a fallback line, or the end of the call after too many. */
  private async fallback(ctx: TenantContext, session: SessionRecord, utterance: string, turn: PreparedTurn): Promise<TurnResult> {
    const count = (this.failures.get(session.id) ?? 0) + 1;
    this.failures.set(session.id, count);
    if (count >= this.deps.maxConsecutiveFailures) {
      return { speech: MODEL_UNAVAILABLE_MESSAGE, kind: 'unavailable', endReason: 'model_unavailable' };
    }
    const speech = pickLine(turn.persona.fallbackLines, turn.state.npcTurns, turn.previous);
    await this.recordTurn(ctx, session, utterance, speech, []);
    return { speech, kind: 'fallback' };
  }

  /**
   * Reads the model stream. Nothing is sent until the fields before `speech` pass; then every
   * sentence is checked before it goes to the sink. A failure before the first sentence means
   * nothing was spoken (`failed`); after it, the reply stops where it is (`stop`).
   */
  private async runStream(
    stream: NonNullable<DialogueModel['stream']>,
    turn: PreparedTurn,
    utterance: string,
    sink: TurnSink,
    signal: AbortSignal,
  ): Promise<StreamOutcome> {
    const { def, state, persona, previous } = turn;
    const controller = new AbortController();
    const forward = () => {
      controller.abort();
    };
    signal.addEventListener('abort', forward);
    if (signal.aborted) controller.abort();
    let sentAny = false;
    let timedOut: 'first_sentence' | 'turn_cap' | undefined;
    // MODEL_TIMEOUT_MS bounds the wait for the first sentence; MODEL_TURN_MAX_MS bounds the reply.
    const firstTimer = setTimeout(() => {
      if (!sentAny) {
        timedOut = 'first_sentence';
        controller.abort();
      }
    }, this.deps.modelTimeoutMs);
    const capTimer = setTimeout(() => {
      timedOut = 'turn_cap';
      controller.abort();
    }, this.deps.modelTurnMaxMs ?? 15_000);

    const reader = new TurnStreamReader();
    const gate = new SpeechGate({ def, persona, state, previousNpcLine: previous });
    let fields: ValidTurnFields | undefined;
    let whole = false;
    let stop: string | undefined;
    try {
      for await (const delta of stream(turn.input, controller.signal)) {
        for (const ev of reader.push(delta)) {
          if (whole || stop !== undefined) break;
          if (ev.kind === 'fields') {
            const f = validateTurnFields(ev.fields, { def, state, utterance });
            if (f.ok) fields = f;
            else if (f.reason === 'invalid_schema') whole = true; // not streamable: check it whole at the end
            else return { kind: 'failed', reason: f.reason, detail: f.detail };
            continue;
          }
          if (fields === undefined) {
            whole = true;
            continue;
          }
          const r = gate.check(ev.text);
          if (r.ok === true) {
            if (r.text !== '') {
              sink.sentence(r.text);
              sentAny = true;
            }
          } else if (r.ok === 'limit') {
            stop = 'too_long';
          } else if (!sentAny) {
            return { kind: 'failed', reason: r.reason, detail: r.detail };
          } else {
            stop = r.reason;
          }
        }
        if (stop !== undefined) break;
      }
    } catch (err) {
      if (!sentAny) return { kind: 'failed', reason: timedOut ?? (signal.aborted ? 'interrupted' : 'model_error'), detail: errorName(err) };
      stop = timedOut ?? (signal.aborted ? 'interrupted' : 'model_error');
    } finally {
      clearTimeout(firstTimer);
      clearTimeout(capTimer);
      signal.removeEventListener('abort', forward);
      controller.abort();
    }

    // Not streamable (fields missing or not first): nothing was sent; check the complete reply.
    if (whole || fields === undefined) return { kind: 'whole', raw: reader.raw };
    if (!sentAny) return { kind: 'failed', reason: stop ?? 'empty_speech' };
    if (stop === undefined && !reader.speechEnded) stop = 'incomplete';
    if (stop === undefined) {
      // Second check of the whole reply, for the record only: it was spoken sentence by sentence.
      const full = validateModelTurn(reader.raw, { def, persona, state, utterance, previousNpcLine: previous });
      if (!full.ok) turn.log.info({ reason: full.reason, detail: full.detail }, 'streamed reply failed the whole-reply check');
    }
    return { kind: 'spoken', fields, gate, stop };
  }

  /** Line spoken when the caller is silent. Not a turn; changes no state. */
  async silenceLine(ctx: TenantContext, session: SessionRecord, attempt: number): Promise<string> {
    const { state } = await this.deps.scenarios.load(ctx, session);
    return pickLine(this.personaFor(session, state).silenceLines, attempt);
  }

  noteInterrupted(sessionId: string, heard: string): void {
    this.deps.memory.truncateLastNpcLine(sessionId, heard);
  }

  endSession(sessionId: string): void {
    this.deps.memory.clear(sessionId);
    this.failures.delete(sessionId);
    this.speakers.delete(sessionId);
    this.pastCallNotes.delete(sessionId);
  }

  /**
   * The past-call note for this session, loaded once. Only counts are logged, never the note.
   * A failure to load means no memory for the call, not a failed turn.
   */
  private async pastCallsNote(ctx: TenantContext, session: SessionRecord, log: Logger): Promise<string | undefined> {
    const loader = this.deps.pastCalls;
    if (loader === undefined) return undefined;
    if (this.pastCallNotes.has(session.id)) return this.pastCallNotes.get(session.id);
    let note: string | undefined;
    try {
      const loaded = await loader.load(ctx, session);
      note = loaded.note;
      log.info({ earlierCalls: loaded.earlierCalls }, 'past-call memory loaded');
    } catch (err) {
      log.warn({ err }, 'past-call memory could not be loaded; continuing without it');
    }
    this.pastCallNotes.set(session.id, note);
    return note;
  }

  /**
   * After a restart, memory is empty although the session has turns. Reload the history from
   * the consented transcript of this session only (P5.2, AC7.6). Without consent there is no
   * transcript and the character continues without earlier lines.
   */
  private async hydrate(ctx: TenantContext, session: SessionRecord, npcTurns: number): Promise<void> {
    if (npcTurns === 0 || this.deps.memory.has(session.id)) return;
    this.deps.memory.load(session.id, await this.deps.transcripts.history(ctx, session));
  }

  /** Applies the trainee turn, accepted disclosures and transitions, then the NPC turn. */
  private async recordTurn(
    ctx: TenantContext,
    session: SessionRecord,
    utterance: string,
    speech: string,
    signals: string[],
    extra?: { disclosures: string[]; requestTransition: { to: string; reason: string } | undefined },
  ): Promise<ScenarioState> {
    const scenarios = this.deps.scenarios;
    const first = await scenarios.apply(ctx, session, { type: 'trainee_turn', signals });
    const speaker = first.state.activeCharacter;
    const npc = await scenarios.apply(ctx, session, { type: 'npc_turn' });
    let state = npc.state;
    const turnId = `N${String(state.lastSeq)}`;
    for (const factId of extra?.disclosures ?? []) {
      state = (await scenarios.apply(ctx, session, { type: 'fact_disclosure_requested', factId, turnId })).state;
    }
    if (extra?.requestTransition) {
      state = (await scenarios.apply(ctx, session, { type: 'transition_requested', ...extra.requestTransition })).state;
    }
    this.deps.memory.append(session.id, { speaker: 'trainee', text: utterance });
    this.deps.memory.append(session.id, { speaker: 'npc', text: speech, characterId: speaker });
    // Turn ids match the engine's turn_counted records, so scoring can cite them (R8.3).
    await this.deps.transcripts.record(ctx, session, [
      { turnId: `T${String(first.state.lastSeq)}`, speaker: 'trainee', text: utterance },
      { turnId: `N${String(npc.state.lastSeq)}`, speaker: 'npc', characterId: speaker, text: speech },
    ]);
    return state;
  }
}
