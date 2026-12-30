import { generateWithTimeout } from '../adapters/model/types.js';
import { OpenAIDialogueModel, type ReasoningEffort } from '../adapters/model/openai.js';
import { loadPersonaDirectory } from '../characters/persona.js';
import { validateModelTurn } from '../characters/output.js';
import { buildDialogueInput } from '../characters/prompt.js';
import { initialState } from '../scenarios/engine.js';
import { loadScenarioDirectory } from '../scenarios/registry.js';

/**
 * `npm run admin -- check-openai` (P3.9, decision 0014). Sends ONE fictional turn to OpenAI
 * with the real adapter and prints the response time, token counts and validation result.
 * It is a paid request: run it only on purpose. The key comes from OPENAI_API_KEY and is
 * never printed; neither is the prompt or the reply text.
 */
export async function checkOpenAI(env: Record<string, string | undefined>): Promise<Record<string, unknown>> {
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
