import type { Logger } from 'pino';
import { generateWithTimeout } from '../adapters/model/types.js';
import type { DialogueModel } from '../characters/dialogue-types.js';
import type { HandoffController } from '../handoffs/controller.js';
import { isHandoffRequest } from '../handoffs/request.js';
import { validateModelTurn } from '../characters/output.js';
import { pickLine, type Persona, type PersonaRegistry } from '../characters/persona.js';
import { buildDialogueInput } from '../characters/prompt.js';
import type { ConversationMemory } from '../memory/conversation.js';
import { buildSessionSummary } from '../memory/summary.js';
import type { TranscriptService } from '../memory/transcript.js';
import type { ScenarioState } from '../scenarios/engine.js';
import type { SessionRecord, TenantContext } from '../store/types.js';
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
}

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
}

/**
 * Runs one NPC turn: deterministic shortcuts, model call, validation, engine events, fallback.
 * The engine decides what is true; the model only proposes speech and observations.
 */
export class DialogueService {
  private readonly failures = new Map<string, number>();
  private readonly speakers = new Map<string, string>();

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
    const { def, state } = await this.deps.scenarios.load(ctx, session);
    const persona = this.personaFor(session, state);
    this.speakers.set(session.id, persona.id);
    const memory = this.deps.memory;
    const log = this.deps.logger.child({ correlationId: session.correlationId, sessionId: session.id });
    await this.hydrate(ctx, session, state.npcTurns);
    const previous = memory.lastNpcLine(session.id);

    const kind = classifyUtterance(utterance);
    if (kind === 'unintelligible') {
      return { speech: pickLine(persona.clarificationLines, state.npcTurns, previous), kind: 'clarify' };
    }
    if (kind === 'repeat_request' || kind === 'slow_down_request') {
      // Repeat the last line exactly; it is not a new turn and changes no state.
      return previous !== undefined
        ? { speech: previous, kind: 'repeat' }
        : { speech: pickLine(persona.clarificationLines, state.npcTurns), kind: 'clarify' };
    }
    if (isHandoffRequest(utterance)) {
      // Deterministic: the engine decides; no model call for handoff requests.
      const h = await this.deps.handoffs.request(ctx, session, utterance);
      return h.kind === 'authorized'
        ? { speech: h.bridgeLine, kind: 'handoff', handoff: { handoffId: h.handoffId, handoffData: h.handoffData } }
        : { speech: h.line, kind: 'handoff_refused' };
    }

    let summary: string | undefined;
    if (memory.dropped(session.id) > 0) {
      summary = buildSessionSummary(def, state);
      await this.deps.transcripts.saveSummary(ctx, session, summary);
    }
    const input = buildDialogueInput(def, persona, state, memory.history(session.id), utterance, summary);
    let raw: string | undefined;
    try {
      raw = await generateWithTimeout(this.deps.model, input, this.deps.modelTimeoutMs);
    } catch (err) {
      log.warn({ err, model: this.deps.model.name }, 'dialogue model failed');
    }
    const validated =
      raw === undefined
        ? undefined
        : validateModelTurn(raw, { def, persona, state, utterance, previousNpcLine: previous });

    if (!validated?.ok) {
      if (validated) log.warn({ reason: validated.reason, detail: validated.detail }, 'model output rejected');
      const count = (this.failures.get(session.id) ?? 0) + 1;
      this.failures.set(session.id, count);
      if (count >= this.deps.maxConsecutiveFailures) {
        return { speech: MODEL_UNAVAILABLE_MESSAGE, kind: 'unavailable', endReason: 'model_unavailable' };
      }
      const speech = pickLine(persona.fallbackLines, state.npcTurns, previous);
      await this.recordTurn(ctx, session, utterance, speech, []);
      return { speech, kind: 'fallback' };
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
