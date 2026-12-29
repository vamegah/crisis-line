import { z } from 'zod';

/**
 * Conversation Relay WebSocket message schemas.
 * Source: https://www.twilio.com/docs/voice/conversationrelay/websocket-messages (accessed 2026-12-29).
 * Inbound schemas accept extra fields (Twilio may add fields). Outbound schemas are strict,
 * because Twilio rejects unknown fields with error 64107.
 */

// ---------- Inbound (Twilio -> CrisisLine) ----------

export const SetupMessage = z.object({
  type: z.literal('setup'),
  sessionId: z.string(),
  callSid: z.string().min(1),
  accountSid: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  direction: z.string().optional(),
  callStatus: z.string().optional(),
  customParameters: z.record(z.string(), z.string()).optional(),
  connectionType: z.enum(['initial', 'reconnect']).optional(),
  reconnectAttempt: z.number().int().optional(),
});

export const PromptMessage = z.object({
  type: z.literal('prompt'),
  voicePrompt: z.string(),
  lang: z.string().optional(),
  last: z.boolean().optional(),
  turnState: z.enum(['start', 'interim', 'end']).optional(),
});

export const InterruptMessage = z.object({
  type: z.literal('interrupt'),
  utteranceUntilInterrupt: z.string(),
  durationUntilInterruptMs: z.number(),
});

export const DtmfMessage = z.object({
  type: z.literal('dtmf'),
  digit: z.string(),
});

export const InfoMessage = z.object({
  type: z.literal('info'),
  name: z.string().optional(),
  value: z.unknown().optional(),
});

export const ErrorMessage = z.object({
  type: z.literal('error'),
  description: z.string(),
});

export const InboundMessage = z.discriminatedUnion('type', [
  SetupMessage,
  PromptMessage,
  InterruptMessage,
  DtmfMessage,
  InfoMessage,
  ErrorMessage,
]);

export type InboundMessage = z.infer<typeof InboundMessage>;
export type SetupMessage = z.infer<typeof SetupMessage>;
export type PromptMessage = z.infer<typeof PromptMessage>;

export type ParseResult =
  | { ok: true; message: InboundMessage }
  | { ok: false; reason: 'invalid_json' | 'unknown_type' | 'invalid_shape'; type?: string };

const KNOWN_TYPES = new Set(['setup', 'prompt', 'interrupt', 'dtmf', 'info', 'error']);

export function parseInbound(raw: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  const type =
    typeof data === 'object' && data !== null && 'type' in data && typeof data.type === 'string'
      ? data.type
      : undefined;
  if (type === undefined || !KNOWN_TYPES.has(type)) {
    return type === undefined ? { ok: false, reason: 'unknown_type' } : { ok: false, reason: 'unknown_type', type };
  }
  const parsed = InboundMessage.safeParse(data);
  return parsed.success ? { ok: true, message: parsed.data } : { ok: false, reason: 'invalid_shape', type };
}

// ---------- Outbound (CrisisLine -> Twilio) ----------

const interruptMode = z.enum(['none', 'dtmf', 'speech', 'any']);

export const TextMessage = z.strictObject({
  type: z.literal('text'),
  token: z.string(),
  last: z.boolean().optional(),
  lang: z.string().optional(),
  interruptible: z.union([interruptMode, z.boolean()]).optional(),
  preemptible: z.boolean().optional(),
});

export const EndMessage = z.strictObject({
  type: z.literal('end'),
  handoffData: z.string().optional(),
});

export const OutboundMessage = z.discriminatedUnion('type', [TextMessage, EndMessage]);
export type OutboundMessage = z.infer<typeof OutboundMessage>;

export class OutboundValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboundValidationError';
  }
}

/** Validates and serializes an outbound message. Throws instead of sending anything invalid. */
export function serializeOutbound(message: unknown): string {
  const parsed = OutboundMessage.safeParse(message);
  if (!parsed.success) {
    throw new OutboundValidationError(
      parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '),
    );
  }
  return JSON.stringify(parsed.data);
}
