import { describe, expect, it } from 'vitest';
import { ModelReplyError, NPC_TURN_SCHEMA_SPEECH_LAST, OpenAIDialogueModel } from '../../src/adapters/model/openai.js';
import { buildDialogueInput } from '../../src/characters/prompt.js';
import { initialState } from '../../src/scenarios/engine.js';
import { ConfigError } from '../../src/config/env.js';
import { demoScenario, makeConfig, persona } from '../helpers.js';

/**
 * Decision 0016: the OpenAI adapter's stream(), fully offline. The SDK gets a fake fetch that
 * answers with server-sent events, so nothing reaches OpenAI. The key is a fake canary.
 */
const FAKE_KEY = 'test-canary-openai-key-not-real-000000';

type Event = Record<string, unknown> & { type: string };

function sse(events: Event[]): string {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

const delta = (text: string): Event => ({ type: 'response.output_text.delta', delta: text, item_id: 'msg', output_index: 0, content_index: 0, sequence_number: 1 });
const completed: Event = {
  type: 'response.completed',
  sequence_number: 9,
  response: { id: 'resp', status: 'completed', output: [], usage: { input_tokens: 1100, output_tokens: 60, total_tokens: 1160 } },
};

function fakeFetch(body: string, status = 200, captured: Record<string, unknown>[] = []): typeof fetch {
  return (_input, init) => {
    captured.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>);
    const type = status === 200 ? 'text/event-stream' : 'application/json';
    return Promise.resolve(new Response(body, { status, headers: { 'content-type': type } }));
  };
}

const model = (f: typeof fetch) => new OpenAIDialogueModel({ apiKey: FAKE_KEY, model: 'gpt-6.1-terra', reasoningEffort: 'none', fetch: f });

function input() {
  const def = demoScenario();
  return buildDialogueInput(def, persona('mara-voss'), initialState(def), [], 'Hello?', undefined, { speechLast: true });
}

async function collect(m: OpenAIDialogueModel): Promise<string[]> {
  const out: string[] = [];
  for await (const piece of m.stream(input(), new AbortController().signal)) out.push(piece);
  return out;
}

describe('streaming settings (decision 0016)', () => {
  it('streaming is off by default; MODEL_TURN_MAX_MS defaults to 15 s', () => {
    expect(makeConfig()).toMatchObject({ dialogueStreaming: false, modelTurnMaxMs: 15_000 });
    expect(makeConfig({ DIALOGUE_STREAMING: 'true', MODEL_TURN_MAX_MS: '20000' })).toMatchObject({ dialogueStreaming: true, modelTurnMaxMs: 20_000 });
  });

  it.each<Record<string, string>>([{ DIALOGUE_STREAMING: 'sometimes' }, { MODEL_TURN_MAX_MS: '500' }, { MODEL_TURN_MAX_MS: '61000' }])('rejects %j', (env) => {
    expect(() => makeConfig(env)).toThrow(ConfigError);
  });
});

describe('OpenAI streaming (decision 0016)', () => {
  it('requests a stream with the speech-last schema and yields the text deltas', async () => {
    const captured: Record<string, unknown>[] = [];
    const m = model(fakeFetch(sse([delta('{"observations":[],'), delta('"speech":"Hi."}'), completed]), 200, captured));
    expect(await collect(m)).toEqual(['{"observations":[],', '"speech":"Hi."}']);
    expect(m.lastUsage).toEqual({ inputTokens: 1100, outputTokens: 60 });
    expect(captured[0]).toMatchObject({
      stream: true,
      store: false,
      text: { format: { type: 'json_schema', strict: true, schema: NPC_TURN_SCHEMA_SPEECH_LAST } },
    });
    expect(Object.keys(NPC_TURN_SCHEMA_SPEECH_LAST.properties).at(-1)).toBe('speech');
  });

  it.each([
    ['an incomplete reply', [delta('{"obs'), { type: 'response.incomplete', sequence_number: 2, response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }], 'status incomplete (max_output_tokens)'],
    ['a refusal', [{ type: 'response.refusal.delta', delta: 'No.', sequence_number: 1 }], 'refused'],
    ['a failed reply', [{ type: 'response.failed', sequence_number: 1, response: { status: 'failed' } }], 'status failed'],
    // The SDK raises the error event itself; the adapter keeps only the error kind.
    ['an error event', [{ type: 'error', message: 'secret detail', sequence_number: 1 }], 'request failed (Error, status none)'],
    ['a stream that ends without completing', [delta('{"speech":"Hi."}')], 'stream ended before the reply completed'],
  ])('throws a ModelReplyError for %s, without content', async (_name, events, message) => {
    const err = await collect(model(fakeFetch(sse(events)))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelReplyError);
    expect((err as Error).message).toContain(message);
    expect((err as Error).message).not.toContain('secret detail');
  });

  it('an HTTP error keeps only the status, never the key', async () => {
    const err = await collect(model(fakeFetch(JSON.stringify({ error: { message: `bad key ${FAKE_KEY}` } }), 401))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelReplyError);
    expect((err as Error).message).toContain('status 401');
    expect((err as Error).message).not.toContain(FAKE_KEY);
  });
});
