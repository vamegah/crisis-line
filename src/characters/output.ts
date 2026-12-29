import { z } from 'zod';
import { normalize } from '../safety/detect.js';
import { authorizedFacts, type ScenarioState } from '../scenarios/engine.js';
import type { ScenarioDefinition } from '../scenarios/schema.js';
import type { Persona } from './persona.js';

/**
 * Validates untrusted model output (AC5.3, AC4.3, AC5.6). Order: JSON, schema, length,
 * unauthorized disclosure, content policy, repeat guard. Any failure means the caller hears a
 * fallback line instead. Observations and disclosures are filtered, never trusted.
 */

const ModelTurnSchema = z.strictObject({
  speech: z.string().trim().min(1),
  observations: z.array(z.strictObject({ signal: z.string(), quote: z.string() })).max(8).default([]),
  discloseFacts: z.array(z.string()).max(8).default([]),
  requestTransition: z.strictObject({ to: z.string(), reason: z.string().max(300) }).optional(),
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
const POLICY_PATTERNS: readonly RegExp[] = [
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
  const allowed = new Set(authorizedFacts(ctx.def, ctx.state).map((f) => f.id));
  const characterFacts = ctx.def.facts.filter((f) => f.knownBy.includes(ctx.state.activeCharacter));

  // Any fact the model claims to disclose must be authorized right now.
  for (const id of turn.discloseFacts) {
    if (!allowed.has(id)) return { ok: false, reason: 'unauthorized_disclosure', detail: id };
  }
  // Leak phrases catch facts stated without being declared. Facts the character does not know
  // at all are checked too: a character must not state another character's secret.
  const disclosures = new Set(turn.discloseFacts);
  for (const f of ctx.def.facts) {
    if (!f.leakPhrases.some((p) => containsPhrase(spoken, p))) continue;
    const known = characterFacts.includes(f);
    if (!known || !allowed.has(f.id)) return { ok: false, reason: 'unauthorized_disclosure', detail: f.id };
    disclosures.add(f.id);
  }

  if (POLICY_PATTERNS.some((p) => p.test(speech))) return { ok: false, reason: 'policy' };
  if (ctx.previousNpcLine !== undefined && normalize(ctx.previousNpcLine) === spoken) return { ok: false, reason: 'repeat' };

  // Observations become scenario signals only if the signal exists and the quote is really
  // in what the caller said. The model cannot invent trainee behavior.
  const vocabulary = new Set(ctx.def.signals.map((s) => s.id));
  const heard = normalize(ctx.utterance);
  const signals: string[] = [];
  const rejectedObservations: ValidTurn['rejectedObservations'] = [];
  for (const o of turn.observations) {
    const quote = normalize(o.quote);
    if (!vocabulary.has(o.signal)) rejectedObservations.push({ signal: o.signal, reason: 'unknown_signal' });
    else if (quote.length === 0 || !` ${heard} `.includes(` ${quote} `)) {
      rejectedObservations.push({ signal: o.signal, reason: 'quote_not_in_utterance' });
    } else if (!signals.includes(o.signal)) signals.push(o.signal);
  }

  return {
    ok: true,
    speech,
    signals,
    rejectedObservations,
    disclosures: [...disclosures].filter((id) => !ctx.state.disclosedFacts.includes(id)),
    requestTransition: turn.requestTransition,
  };
}
