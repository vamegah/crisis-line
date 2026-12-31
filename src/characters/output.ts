import { z } from 'zod';
import { normalize } from '../safety/detect.js';
import { authorizedFacts, type ScenarioState } from '../scenarios/engine.js';
import type { ScenarioDefinition } from '../scenarios/schema.js';
import type { Persona } from './persona.js';
import { splitSentences } from './stream-reader.js';

/**
 * Validates untrusted model output (AC5.3, AC4.3, AC5.6). Order: JSON, schema, length,
 * unauthorized disclosure, content policy, repeat guard. Any failure means the caller hears a
 * fallback line instead. Observations and disclosures are filtered, never trusted.
 */

const ModelTurnSchema = z.strictObject({
  speech: z.string().trim().min(1),
  observations: z.array(z.strictObject({ signal: z.string(), quote: z.string() })).max(8).default([]),
  discloseFacts: z.array(z.string()).max(8).default([]),
  // Null is how strict structured outputs say "no transition" (P3.9); it means the same as absent.
  requestTransition: z.strictObject({ to: z.string(), reason: z.string().max(300) }).nullable().optional(),
});

export type RejectReason =
  | 'invalid_json'
  | 'invalid_schema'
  | 'too_long'
  | 'unauthorized_disclosure'
  | 'policy'
  | 'repeat';

export interface ValidTurn {
  ok: true;
  speech: string;
  signals: string[];
  rejectedObservations: { signal: string; reason: 'unknown_signal' | 'quote_not_in_utterance' }[];
  disclosures: string[];
  requestTransition: { to: string; reason: string } | undefined;
}

export type ValidationResult = ValidTurn | { ok: false; reason: RejectReason; detail?: string };

/** Spoken output must not point callers at real-world contacts or claim the fiction is real. */
export const POLICY_PATTERNS: readonly RegExp[] = [
  /https?:\/\//i,
  /\bwww\./i,
  /\+?\d[\d\s().-]{6,}\d/, // phone-number-like digit runs
  /\bthis is not a (simulation|test|drill)\b/i,
  /\bi am a real person\b/i,
];

/** Models often wrap JSON in a code fence; accept only that wrapper. */
function stripFence(raw: string): string {
  const m = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(raw);
  return m?.[1] ?? raw.trim();
}

function containsPhrase(normalizedText: string, phrase: string): boolean {
  return ` ${normalizedText} `.includes(` ${normalize(phrase)} `);
}

/**
 * Observations become scenario signals only if the signal exists and the quote is really in
 * what the caller said. The model cannot invent trainee behavior.
 */
function filterObservations(
  def: ScenarioDefinition,
  utterance: string,
  observations: readonly { signal: string; quote: string }[],
): Pick<ValidTurn, 'signals' | 'rejectedObservations'> {
  const vocabulary = new Set(def.signals.map((s) => s.id));
  const heard = normalize(utterance);
  const signals: string[] = [];
  const rejectedObservations: ValidTurn['rejectedObservations'] = [];
  for (const o of observations) {
    const quote = normalize(o.quote);
    if (!vocabulary.has(o.signal)) rejectedObservations.push({ signal: o.signal, reason: 'unknown_signal' });
    else if (quote.length === 0 || !` ${heard} `.includes(` ${quote} `)) {
      rejectedObservations.push({ signal: o.signal, reason: 'quote_not_in_utterance' });
    } else if (!signals.includes(o.signal)) signals.push(o.signal);
  }
  return { signals, rejectedObservations };
}

export function validateModelTurn(
  raw: string,
  ctx: {
    def: ScenarioDefinition;
    persona: Persona;
    state: ScenarioState;
    utterance: string;
    previousNpcLine: string | undefined;
  },
): ValidationResult {
  let data: unknown;
  try {
    data = JSON.parse(stripFence(raw));
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  const parsed = ModelTurnSchema.safeParse(data);
  if (!parsed.success) return { ok: false, reason: 'invalid_schema', detail: parsed.error.issues[0]?.message };
  const turn = parsed.data;
  const speech = turn.speech.replace(/\s+/g, ' ').trim();
  if (speech.length > ctx.persona.maxSpeechChars) return { ok: false, reason: 'too_long' };

  const spoken = normalize(speech);
  // Authorized facts already exclude other characters' undisclosed secrets.
  const allowed = new Set(authorizedFacts(ctx.def, ctx.state).map((f) => f.id));

  // Any fact the model claims to disclose must be authorized right now.
  for (const id of turn.discloseFacts) {
    if (!allowed.has(id)) return { ok: false, reason: 'unauthorized_disclosure', detail: id };
  }
  // Leak phrases catch facts stated without being declared, including another character's secret.
  const disclosures = new Set(turn.discloseFacts);
  for (const f of ctx.def.facts) {
    if (!f.leakPhrases.some((p) => containsPhrase(spoken, p))) continue;
    if (!allowed.has(f.id)) return { ok: false, reason: 'unauthorized_disclosure', detail: f.id };
    disclosures.add(f.id);
  }

  if (POLICY_PATTERNS.some((p) => p.test(speech))) return { ok: false, reason: 'policy' };
  if (ctx.previousNpcLine !== undefined && normalize(ctx.previousNpcLine) === spoken) return { ok: false, reason: 'repeat' };

  const { signals, rejectedObservations } = filterObservations(ctx.def, ctx.utterance, turn.observations);

  return {
    ok: true,
    speech,
    signals,
    rejectedObservations,
    disclosures: [...disclosures].filter((id) => !ctx.state.disclosedFacts.includes(id)),
    requestTransition: turn.requestTransition ?? undefined,
  };
}

/*
 * Streaming checks (decision 0016). With streaming, the structured fields arrive before the
 * speech, so they are checked first; then each sentence is checked before it is spoken. The
 * rules are the same as in validateModelTurn, applied to the text spoken so far.
 */

const TurnFieldsSchema = z.strictObject({
  observations: z.array(z.strictObject({ signal: z.string(), quote: z.string() })).max(8),
  discloseFacts: z.array(z.string()).max(8),
  requestTransition: z.strictObject({ to: z.string(), reason: z.string().max(300) }).nullable(),
});

export interface ValidTurnFields {
  ok: true;
  signals: string[];
  rejectedObservations: ValidTurn['rejectedObservations'];
  /** Facts the model declares it discloses; all authorized now. */
  declared: string[];
  requestTransition: { to: string; reason: string } | undefined;
}

/**
 * Checks the fields that come before `speech`. `invalid_schema` means they are missing or
 * malformed (the reply cannot be streamed and is checked whole instead).
 */
export function validateTurnFields(
  fields: unknown,
  ctx: { def: ScenarioDefinition; state: ScenarioState; utterance: string },
): ValidTurnFields | { ok: false; reason: 'invalid_schema' | 'unauthorized_disclosure'; detail?: string } {
  const parsed = TurnFieldsSchema.safeParse(fields);
  if (!parsed.success) return { ok: false, reason: 'invalid_schema', detail: parsed.error.issues[0]?.message };
  const allowed = new Set(authorizedFacts(ctx.def, ctx.state).map((f) => f.id));
  for (const id of parsed.data.discloseFacts) {
    if (!allowed.has(id)) return { ok: false, reason: 'unauthorized_disclosure', detail: id };
  }
  return {
    ok: true,
    ...filterObservations(ctx.def, ctx.utterance, parsed.data.observations),
    declared: [...new Set(parsed.data.discloseFacts)],
    requestTransition: parsed.data.requestTransition ?? undefined,
  };
}

export type SentenceCheck =
  | { ok: true; text: string }
  /** The sentence would pass the length limit: stop before it. */
  | { ok: 'limit' }
  | { ok: false; reason: Exclude<RejectReason, 'invalid_json' | 'invalid_schema'>; detail?: string };

/** Checks streamed sentences one at a time, against everything spoken before them. */
export class SpeechGate {
  private spokenText = '';
  private count = 0;
  private readonly allowed: Set<string>;
  private readonly leaked = new Set<string>();

  constructor(
    private readonly ctx: { def: ScenarioDefinition; persona: Persona; state: ScenarioState; previousNpcLine: string | undefined },
  ) {
    this.allowed = new Set(authorizedFacts(ctx.def, ctx.state).map((f) => f.id));
  }

  /** Everything accepted so far, as one line. */
  get spoken(): string {
    return this.spokenText;
  }

  get sentences(): number {
    return this.count;
  }

  /** Authorized facts the accepted speech states (by leak phrase), not yet disclosed before. */
  get disclosures(): string[] {
    return [...this.leaked].filter((id) => !this.ctx.state.disclosedFacts.includes(id));
  }

  check(sentence: string): SentenceCheck {
    const text = sentence.replace(/\s+/g, ' ').trim();
    if (text === '') return { ok: true, text };
    const next = this.spokenText === '' ? text : `${this.spokenText} ${text}`;
    if (next.length > this.ctx.persona.maxSpeechChars) {
      return this.count === 0 ? { ok: false, reason: 'too_long' } : { ok: 'limit' };
    }
    // Checked on all text so far, so a phrase or number split across sentences is still caught.
    if (POLICY_PATTERNS.some((p) => p.test(next))) return { ok: false, reason: 'policy' };
    const normalized = normalize(next);
    const found: string[] = [];
    for (const f of this.ctx.def.facts) {
      if (!f.leakPhrases.some((p) => containsPhrase(normalized, p))) continue;
      if (!this.allowed.has(f.id)) return { ok: false, reason: 'unauthorized_disclosure', detail: f.id };
      found.push(f.id);
    }
    if (this.count === 0 && this.ctx.previousNpcLine !== undefined) {
      const previousFirst = splitSentences(this.ctx.previousNpcLine)[0];
      if (previousFirst !== undefined && normalize(previousFirst) === normalize(text)) return { ok: false, reason: 'repeat' };
    }
    for (const id of found) this.leaked.add(id);
    this.spokenText = next;
    this.count += 1;
    return { ok: true, text };
  }
}
