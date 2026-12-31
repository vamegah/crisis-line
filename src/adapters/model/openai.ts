import OpenAI from 'openai';
import type { DialogueInput, DialogueModel } from '../../characters/dialogue-types.js';

/**
 * OpenAI dialogue adapter (P3.9, decisions 0003 and 0014). Contract verified against
 * https://developers.openai.com/api/docs/guides/structured-outputs and the Responses API
 * reference (accessed 2026-12-30), SDK `openai` 7.83.0:
 * - `client.responses.create` with `instructions` (system prompt) and `input` messages;
 * - `text.format` = strict `json_schema`, so the reply has the shape the validator expects;
 * - `store: false`, so OpenAI does not keep the response as application state;
 * - no SDK retries: the caller waits on the line, and timeouts and fallback lines are handled
 *   by `generateWithTimeout` and the dialogue service.
 *
 * The reply text is returned unchanged; `validateModelTurn` still checks every reply.
 */

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high';

export interface OpenAIDialogueOptions {
  apiKey: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  /** Cap on output tokens, reasoning included. A spoken reply needs far fewer. */
  maxOutputTokens?: number;
  /** Network timeout in ms; the dialogue timeout normally aborts first. */
  timeoutMs?: number;
  /** Test seam: the SDK's fetch. Production uses the global fetch. */
  fetch?: typeof fetch;
}

/** Thrown for an answer that has no usable text: refused, cut off or failed. Holds no content. */
export class ModelReplyError extends Error {
  constructor(reason: string) {
    super(`openai reply not usable: ${reason}`);
    this.name = 'ModelReplyError';
  }
}

/**
 * Strict-mode schema of one character turn (mirrors ModelTurnSchema in characters/output.ts).
 * Strict mode needs every property listed as required, so the optional transition is nullable.
 */
export const NPC_TURN_SCHEMA = {
  type: 'object',
  properties: {
    speech: { type: 'string' },
    observations: {
      type: 'array',
      items: {
        type: 'object',
        properties: { signal: { type: 'string' }, quote: { type: 'string' } },
        required: ['signal', 'quote'],
        additionalProperties: false,
      },
    },
    discloseFacts: { type: 'array', items: { type: 'string' } },
    requestTransition: {
      anyOf: [
        {
          type: 'object',
          properties: { to: { type: 'string' }, reason: { type: 'string' } },
          required: ['to', 'reason'],
          additionalProperties: false,
        },
        { type: 'null' },
      ],
    },
  },
  required: ['speech', 'observations', 'discloseFacts', 'requestTransition'],
  additionalProperties: false,
} as const;

/**
 * Streaming variant (decision 0016): the same fields with `speech` last. Structured Outputs
 * "emits keys in the order they appear in the schema" (structured-outputs guide, "Key ordering",
 * read 2026-12-30), so the fields can be checked before any speech is played.
 */
export const NPC_TURN_SCHEMA_SPEECH_LAST = {
  type: 'object',
  properties: {
    observations: NPC_TURN_SCHEMA.properties.observations,
    discloseFacts: NPC_TURN_SCHEMA.properties.discloseFacts,
    requestTransition: NPC_TURN_SCHEMA.properties.requestTransition,
    speech: NPC_TURN_SCHEMA.properties.speech,
  },
  required: ['observations', 'discloseFacts', 'requestTransition', 'speech'],
  additionalProperties: false,
} as const;

/** SDK errors can carry request details; keep only the kind and HTTP status. */
function requestError(err: unknown): ModelReplyError {
  if (err instanceof ModelReplyError) return err;
  const raw = typeof err === 'object' && err !== null && 'status' in err ? err.status : undefined;
  const status = typeof raw === 'number' || typeof raw === 'string' ? String(raw) : 'none';
  return new ModelReplyError(`request failed (${err instanceof Error ? err.name : 'error'}, status ${status})`);
}

export class OpenAIDialogueModel implements DialogueModel {
  readonly name: string;
  private readonly client: OpenAI;
  /** Token counts of the last completed reply, for the live check. No content. */
  lastUsage: { inputTokens: number; outputTokens: number } | undefined;

  constructor(private readonly opts: OpenAIDialogueOptions) {
    this.name = `openai:${opts.model}`;
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      maxRetries: 0,
      timeout: opts.timeoutMs ?? 15_000,
      // The SDK must never log request bodies (caller speech) or headers (the key).
      logLevel: 'off',
      ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
    });
  }

  private body(input: DialogueInput, schema: typeof NPC_TURN_SCHEMA | typeof NPC_TURN_SCHEMA_SPEECH_LAST) {
    return {
      model: this.opts.model,
      instructions: input.system,
      input: input.messages.map((m) => ({ role: m.role, content: m.content })),
      text: { format: { type: 'json_schema' as const, name: 'npc_turn', strict: true, schema } },
      reasoning: { effort: this.opts.reasoningEffort },
      max_output_tokens: this.opts.maxOutputTokens ?? 400,
      store: false,
    };
  }

  /**
   * Streams the reply text (decision 0016). Yields `response.output_text.delta` pieces. Text
   * deltas do not prove the reply completed (structured-outputs guide), so this throws unless
   * `response.completed` arrives; refusals, failures and incomplete replies also throw.
   */
  async *stream(input: DialogueInput, signal: AbortSignal): AsyncGenerator<string> {
    let events;
    try {
      events = await this.client.responses.create({ ...this.body(input, NPC_TURN_SCHEMA_SPEECH_LAST), stream: true }, { signal });
    } catch (err) {
      throw requestError(err);
    }
    let completed = false;
    try {
      for await (const event of events) {
        switch (event.type) {
          case 'response.output_text.delta':
            yield event.delta;
            break;
          case 'response.refusal.delta':
            throw new ModelReplyError('refused');
          case 'response.failed':
            throw new ModelReplyError('status failed');
          case 'response.incomplete':
            throw new ModelReplyError(`status incomplete${event.response.incomplete_details?.reason ? ` (${event.response.incomplete_details.reason})` : ''}`);
          case 'error':
            throw new ModelReplyError('stream error');
          case 'response.completed':
            completed = true;
            if (event.response.usage) {
              this.lastUsage = { inputTokens: event.response.usage.input_tokens, outputTokens: event.response.usage.output_tokens };
            }
            break;
          default:
            break;
        }
      }
    } catch (err) {
      throw requestError(err);
    }
    if (!completed) throw new ModelReplyError('stream ended before the reply completed');
  }

  async generate(input: DialogueInput, signal: AbortSignal): Promise<string> {
    let response;
    try {
      response = await this.client.responses.create(this.body(input, NPC_TURN_SCHEMA), { signal });
    } catch (err) {
      throw requestError(err);
    }
    if (response.status !== 'completed') {
      throw new ModelReplyError(`status ${String(response.status)}${response.incomplete_details?.reason ? ` (${response.incomplete_details.reason})` : ''}`);
    }
    for (const item of response.output) {
      if (item.type === 'message' && item.content.some((c) => c.type === 'refusal')) throw new ModelReplyError('refused');
    }
    const text = response.output_text;
    if (text.trim() === '') throw new ModelReplyError('empty reply');
    if (response.usage) this.lastUsage = { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };
    return text;
  }
}
