import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config/env.js';
import type { SignatureValidator } from '../adapters/twilio/signature.js';
import type { SessionService } from '../simulation/session-service.js';
import type { SessionRecord, TenantContext } from '../store/types.js';
import { TRAINING_NOTICE } from '../safety/notices.js';
import { buildConversationRelayTwiml, buildUnavailableTwiml } from './twiml.js';
import type { FixedWindowRateLimiter } from './rate-limit.js';

export const VOICE_WEBHOOK_PATH = '/voice';
export const RELAY_WS_PATH = '/relay';

export function websocketUrl(config: AppConfig): string {
  return `${config.publicBaseUrl.replace(/^https:/, 'wss:')}${RELAY_WS_PATH}`;
}

function toStringParams(body: unknown): Record<string, string | string[]> | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(body)) {
    if (typeof v === 'string') out[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[k] = v;
    else return undefined;
  }
  return out;
}

function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export interface VoiceWebhookDeps {
  config: AppConfig;
  tenant: TenantContext;
  validator: SignatureValidator;
  sessions: SessionService;
  rateLimiter: FixedWindowRateLimiter;
  /** Voice settings of the character who opens the call; empty fields fall back to config. */
  openingVoice: (session: SessionRecord) => Partial<Pick<AppConfig['relay'], 'ttsProvider' | 'voice' | 'language'>>;
}

export function registerVoiceWebhook(app: FastifyInstance, deps: VoiceWebhookDeps): void {
  app.post(VOICE_WEBHOOK_PATH, async (req, reply) => {
    if (!deps.rateLimiter.allow(req.ip)) {
      req.log.warn('voice webhook rate limited');
      return reply.code(429).type('text/plain').send('Too Many Requests');
    }

    const params = toStringParams(req.body);
    const signature = req.headers['x-twilio-signature'];
    // Twilio signs the full public URL including the query string.
    const url = `${deps.config.publicBaseUrl}${req.url}`;
    if (
      params === undefined ||
      typeof signature !== 'string' ||
      !deps.validator.isValid(signature, url, params)
    ) {
      req.log.warn('voice webhook rejected: invalid or missing signature');
      return reply.code(403).type('text/plain').send('Forbidden');
    }

    const callSid = params.CallSid;
    if (typeof callSid !== 'string' || !/^CA[0-9a-fA-F]{32}$/.test(callSid)) {
      req.log.warn('voice webhook rejected: missing or malformed CallSid');
      return reply.code(400).type('text/plain').send('Bad Request');
    }

    try {
      const session = await deps.sessions.registerCall(deps.tenant, callSid);
      req.log.info({ correlationId: session.correlationId, sessionId: session.id }, 'voice webhook accepted');
      const twiml = buildConversationRelayTwiml({
        websocketUrl: websocketUrl(deps.config),
        welcomeGreeting: TRAINING_NOTICE,
        relay: { ...deps.config.relay, ...definedOnly(deps.openingVoice(session)) },
        parameters: { correlationId: session.correlationId },
      });
      return await reply.type('text/xml').send(twiml);
    } catch (err) {
      req.log.error({ err }, 'voice webhook failed to register session');
      return reply.code(200).type('text/xml').send(buildUnavailableTwiml());
    }
  });
}
