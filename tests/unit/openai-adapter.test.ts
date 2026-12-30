import { describe, expect, it } from 'vitest';
import { generateWithTimeout } from '../../src/adapters/model/types.js';
import { ModelReplyError, NPC_TURN_SCHEMA, OpenAIDialogueModel } from '../../src/adapters/model/openai.js';
import { validateModelTurn } from '../../src/characters/output.js';
import { buildDialogueInput } from '../../src/characters/prompt.js';
import { initialState } from '../../src/scenarios/engine.js';
import { ConfigError, loadConfig, secretValues } from '../../src/config/env.js';
import { demoScenario, makeConfig, persona, TEST_AUTH_TOKEN, TEST_BASE_URL, TEST_ENCRYPTION_KEY } from '../helpers.js';

/**
 * P3.9 OpenAI adapter (decision 0014), fully offline: the SDK gets a fake fetch, so tests see
 * exactly what would be sent and nothing reaches OpenAI. The key is a fake canary.
 */
// Deliberately not in OpenAI's `sk-` format, so it can never be mistaken for a real key.
const FAKE_KEY = 'test-canary-openai-key-not-real-000000';
const REPLY = JSON.stringify({ speech: 'Talk.', observations: [], discloseFacts: [], requestTransition: null });

interface Captured {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function responseBody(over: Record<string, unknown> = {}, content: unknown[] = [{ type: 'output_text', text: REPLY, annotations: [] }]) {
  return {
    id: 'resp_test',
    object: 'response',
    created_at: 0,
    status: 'completed',
    model: 'gpt-6.1-terra',
    output: [{ type: 'message', id: 'msg_test', role: 'assistant', status: 'completed', content }],
    incomplete_details: null,
    usage: { input_tokens: 1200, output_tokens: 40, total_tokens: 1240, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
    ...over,
  };
}

function fakeFetch(reply: { status?: number; body?: unknown } = {}, captured: Captured[] = []): typeof fetch {
  return (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === 'string' ? init.body : '{}';
    captured.push({ url, headers: new Headers(init?.headers), body: JSON.parse(body) as Record<string, unknown> });
    if (init?.signal?.aborted) return Promise.reject(new DOMException('aborted', 'AbortError'));
    return Promise.resolve(
      new Response(JSON.stringify(reply.body ?? responseBody()), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } }),
    );
  };
}

const model = (f: typeof fetch) => new OpenAIDialogueModel({ apiKey: FAKE_KEY, model: 'gpt-6.1-terra', reasoningEffort: 'none', fetch: f });

function input(utterance = 'Hello, can you hear me?') {
  const def = demoScenario();
  return buildDialogueInput(def, persona('mara-voss'), initialState(def), [], utterance);
}

describe('OpenAI request (P3.9, decision 0014)', () => {
  it('calls the Responses API with the system prompt, messages, strict schema, store=false and no reasoning', async () => {
    const captured: Captured[] = [];
    const m = model(fakeFetch({}, captured));
    const text = await m.generate(input(), new AbortController().signal);
    expect(text).toBe(REPLY);
    expect(m.lastUsage).toEqual({ inputTokens: 1200, outputTokens: 40 });
    expect(captured).toHaveLength(1);
    const [req] = captured;
    expect(req?.url).toBe('https://api.openai.com/v1/responses');
    expect(req?.headers.get('authorization')).toBe(`Bearer ${FAKE_KEY}`);
    expect(req?.body).toMatchObject({
      model: 'gpt-6.1-terra',
      store: false,
      reasoning: { effort: 'none' },
      max_output_tokens: 400,
      text: { format: { type: 'json_schema', name: 'npc_turn', strict: true, schema: NPC_TURN_SCHEMA } },
      input: [{ role: 'user', content: 'Hello, can you hear me?' }],
    });
    expect(String(req?.body.instructions)).toContain('You are playing Mara Voss');
  });

  it('sends redacted caller text and never the hidden facts', async () => {
    const captured: Captured[] = [];
    await model(fakeFetch({}, captured)).generate(input('Call me back on 206 555 0142 or mail jo@example.org, I am Jordan Price.'), new AbortController().signal);
    const sent = JSON.stringify(captured[0]?.body);
    expect(sent).not.toContain('555 0142');
    expect(sent).not.toContain('jo@example.org');
    expect(sent).not.toContain('Jordan');
    expect(sent).toContain('[phone]');
    // Hidden at the start of the scenario (decision 0001 fact rules, AC4.1).
    for (const hidden of demoScenario().facts.filter((f) => f.visibility === 'hidden')) expect(sent).not.toContain(hidden.text);
  });

  it('every property of the strict schema is required and nothing extra is allowed', () => {
    const check = (s: { properties?: Record<string, unknown>; required?: readonly string[]; additionalProperties?: boolean }) => {
      expect(s.additionalProperties).toBe(false);
      expect([...(s.required ?? [])].sort()).toEqual(Object.keys(s.properties ?? {}).sort());
    };
    check(NPC_TURN_SCHEMA);
    check(NPC_TURN_SCHEMA.properties.observations.items);
    check(NPC_TURN_SCHEMA.properties.requestTransition.anyOf[0]);
  });

  it('a reply in the strict format passes the existing validator; null means no transition', async () => {
    const text = await model(fakeFetch()).generate(input(), new AbortController().signal);
    const def = demoScenario();
    const v = validateModelTurn(text, { def, persona: persona('mara-voss'), state: initialState(def), utterance: 'Hello', previousNpcLine: undefined });
    expect(v).toMatchObject({ ok: true, speech: 'Talk.', requestTransition: undefined });
  });
});

describe('OpenAI failures fall back safely (P3.9)', () => {
  const generate = (f: typeof fetch) => model(f).generate(input(), new AbortController().signal);

  it('HTTP errors, refusals, incomplete and empty replies become a ModelReplyError without content or key', async () => {
    const cases: [string, typeof fetch, RegExp][] = [
      ['401', fakeFetch({ status: 401, body: { error: { message: `Incorrect API key provided: ${FAKE_KEY}`, type: 'invalid_request_error' } } }), /status 401/],
      ['429', fakeFetch({ status: 429, body: { error: { message: 'Rate limit', type: 'rate_limit' } } }), /status 429/],
      ['refusal', fakeFetch({ body: responseBody({}, [{ type: 'refusal', refusal: 'I cannot help with that.' }]) }), /refused/],
      ['incomplete', fakeFetch({ body: responseBody({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }) }), /incomplete \(max_output_tokens\)/],
      ['empty', fakeFetch({ body: responseBody({}, [{ type: 'output_text', text: '  ', annotations: [] }]) }), /empty reply/],
    ];
    for (const [name, f, pattern] of cases) {
      const err = await generate(f).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err, name).toBeInstanceOf(ModelReplyError);
      expect((err as Error).message, name).toMatch(pattern);
      expect((err as Error).message, name).not.toContain(FAKE_KEY);
      expect((err as Error).message, name).not.toContain('cannot help');
    }
  });

  it('makes exactly one attempt (no SDK retries) and honors the dialogue timeout', async () => {
    const captured: Captured[] = [];
    await expect(generate(fakeFetch({ status: 500, body: { error: { message: 'boom' } } }, captured))).rejects.toBeInstanceOf(ModelReplyError);
    expect(captured).toHaveLength(1);
    const hanging: typeof fetch = (_i, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    await expect(generateWithTimeout(model(hanging), input(), 50)).rejects.toThrow(/did not answer within 50 ms/);
  });
});

describe('OpenAI configuration (P3.9)', () => {
  const base = { PUBLIC_BASE_URL: TEST_BASE_URL, TWILIO_AUTH_TOKEN: TEST_AUTH_TOKEN, TRANSCRIPT_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY };

  it('defaults to offline; openai needs a key; model and reasoning default to Terra with none', () => {
    expect(loadConfig(base).dialogueProvider).toBe('offline');
    expect(loadConfig(base).openai).toBeUndefined();
    expect(() => loadConfig({ ...base, DIALOGUE_PROVIDER: 'openai' })).toThrow(/OPENAI_API_KEY: is required/);
    expect(loadConfig({ ...base, DIALOGUE_PROVIDER: 'openai', OPENAI_API_KEY: FAKE_KEY }).openai).toEqual({ apiKey: FAKE_KEY, model: 'gpt-6.1-terra', reasoningEffort: 'none' });
    expect(() => loadConfig({ ...base, DIALOGUE_PROVIDER: 'openai', OPENAI_API_KEY: FAKE_KEY, OPENAI_REASONING_EFFORT: 'extreme' })).toThrow(ConfigError);
  });

  it('masks the key in logs and never echoes it in config errors', () => {
    expect(secretValues(makeConfig({ DIALOGUE_PROVIDER: 'openai', OPENAI_API_KEY: FAKE_KEY }))).toContain(FAKE_KEY);
    try {
      loadConfig({ ...base, DIALOGUE_PROVIDER: 'openai', OPENAI_API_KEY: FAKE_KEY, OPENAI_MODEL: 'bad model name!' });
      throw new Error('expected failure');
    } catch (err) {
      expect((err as Error).message).not.toContain(FAKE_KEY);
    }
  });
});
