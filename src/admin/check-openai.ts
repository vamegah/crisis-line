import { generateWithTimeout } from '../adapters/model/types.js';
import { OpenAIDialogueModel, type ReasoningEffort } from '../adapters/model/openai.js';
import { loadPersonaDirectory } from '../characters/persona.js';
import { SpeechGate, validateModelTurn, validateTurnFields } from '../characters/output.js';
import type { Persona } from '../characters/persona.js';
import { buildDialogueInput } from '../characters/prompt.js';
import { TurnStreamReader } from '../characters/stream-reader.js';
import { initialState, type ScenarioState } from '../scenarios/engine.js';
import { loadScenarioDirectory } from '../scenarios/registry.js';
import type { ScenarioDefinition } from '../scenarios/schema.js';

/**
 * `npm run admin -- check-openai` (P3.9, decision 0014). Sends ONE fictional turn to OpenAI
 * with the real adapter and prints the response time, token counts and validation result.
 * It is a paid request: run it only on purpose. The key comes from OPENAI_API_KEY and is
 * never printed; neither is the prompt or the reply text.
 */
export async function checkOpenAI(
  env: Record<string, string | undefined>,
  /** `stream`: the streamed form (decision 0016), with time to the first checked sentence. */
  opts: { stream?: boolean } = {},
): Promise<Record<string, unknown>> {
  const apiKey = env.OPENAI_API_KEY;
  if (apiKey === undefined || apiKey === '') throw new Error('OPENAI_API_KEY is not set');
  const modelName = env.OPENAI_MODEL ?? 'gpt-6.1-terra';
  const effort = (env.OPENAI_REASONING_EFFORT ?? 'none') as ReasoningEffort;
  const timeoutMs = Number(env.MODEL_TIMEOUT_MS ?? '8000');

  const registry = loadScenarioDirectory();
  const def = registry.get('harbor-freight-ransomware', '1.1.0');
  if (!def) throw new Error('scenario harbor-freight-ransomware@1.1.0 is missing');
  const persona = loadPersonaDirectory(registry).get(def.id, def.version, def.initialCharacter);
  if (!persona) throw new Error('persona missing');
  const state = initialState(def);
  const utterance = 'Hello, this is the incident lead. It sounds like you are under pressure. What would it take to get more time?';

  const model = new OpenAIDialogueModel({ apiKey, model: modelName, reasoningEffort: effort, timeoutMs: timeoutMs + 1_000 });
  if (opts.stream === true) return streamCheck(model, { def, persona, state, utterance, modelName, effort, timeoutMs });
  const started = performance.now();
  let raw: string;
  try {
    raw = await generateWithTimeout(model, buildDialogueInput(def, persona, state, [], utterance), timeoutMs);
  } catch (err) {
    return { ok: false, model: modelName, reasoningEffort: effort, latencyMs: Math.round(performance.now() - started), error: err instanceof Error ? err.message : 'error' };
  }
  const latencyMs = Math.round(performance.now() - started);
  const v = validateModelTurn(raw, { def, persona, state, utterance, previousNpcLine: undefined });
  return {
    ok: v.ok,
    model: modelName,
    reasoningEffort: effort,
    latencyMs,
    timeoutMs,
    usage: model.lastUsage,
    validation: v.ok
      ? { speechChars: v.speech.length, signals: v.signals, rejectedObservations: v.rejectedObservations.length, disclosures: v.disclosures }
      : { reason: v.reason },
  };
}

/**
 * Streamed form of the check (decision 0016): the same turn through `stream()`, the reader and
 * the per-sentence checks the server uses. Reports time to the first sentence that would be
 * spoken and to the end of the reply; never the text.
 */
async function streamCheck(
  model: OpenAIDialogueModel,
  t: { def: ScenarioDefinition; persona: Persona; state: ScenarioState; utterance: string; modelName: string; effort: ReasoningEffort; timeoutMs: number },
): Promise<Record<string, unknown>> {
  const { def, persona, state, utterance } = t;
  const base = { model: t.modelName, reasoningEffort: t.effort, streamed: true, timeoutMs: t.timeoutMs };
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, t.timeoutMs * 2);
  const reader = new TurnStreamReader();
  const gate = new SpeechGate({ def, persona, state, previousNpcLine: undefined });
  const started = performance.now();
  let firstSentenceMs: number | undefined;
  let fieldsCheck: string | undefined;
  let sentenceCheck: string | undefined;
  try {
    for await (const delta of model.stream(buildDialogueInput(def, persona, state, [], utterance, undefined, { speechLast: true }), controller.signal)) {
      for (const ev of reader.push(delta)) {
        if (ev.kind === 'fields') {
          const f = validateTurnFields(ev.fields, { def, state, utterance });
          fieldsCheck = f.ok ? 'ok' : f.reason;
        } else if (sentenceCheck === undefined) {
          const r = gate.check(ev.text);
          if (r.ok === true) firstSentenceMs ??= Math.round(performance.now() - started);
          else sentenceCheck = r.ok === 'limit' ? 'too_long' : r.reason;
        }
      }
    }
  } catch (err) {
    return { ...base, ok: false, totalMs: Math.round(performance.now() - started), firstSentenceMs, error: err instanceof Error ? err.message : 'error' };
  } finally {
    clearTimeout(timer);
  }
  const totalMs = Math.round(performance.now() - started);
  const v = validateModelTurn(reader.raw, { def, persona, state, utterance, previousNpcLine: undefined });
  return {
    ...base,
    ok: v.ok && fieldsCheck === 'ok' && sentenceCheck === undefined,
    firstSentenceMs,
    totalMs,
    sentences: gate.sentences,
    fieldsCheck: fieldsCheck ?? 'missing (speech was not last)',
    sentenceCheck: sentenceCheck ?? 'ok',
    usage: model.lastUsage,
    validation: v.ok
      ? { speechChars: v.speech.length, signals: v.signals, rejectedObservations: v.rejectedObservations.length, disclosures: v.disclosures }
      : { reason: v.reason },
  };
}
