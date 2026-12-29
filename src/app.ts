import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyInstance, type RawServerDefault } from 'fastify';
import type { Logger } from 'pino';
import type { AppConfig } from './config/env.js';
import { createTwilioSignatureValidator, type SignatureValidator } from './adapters/twilio/signature.js';
import { placeholderResponder, type TurnResponder } from './simulation/relay-connection.js';
import { SessionService, type Clock, type Timers } from './simulation/session-service.js';
import type { SessionRepository, TenantContext } from './store/types.js';
import { registerHealthRoutes } from './voice/health.js';
import { FixedWindowRateLimiter } from './voice/rate-limit.js';
import { registerVoiceWebhook, websocketUrl } from './voice/webhook.js';
import { attachRelayWebSocket } from './voice/ws.js';

/** Twilio webhook bodies are small; this caps memory use from oversized requests. */
const BODY_LIMIT_BYTES = 16 * 1024;

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  repo: SessionRepository;
  clock?: Clock;
  timers?: Timers;
  newId?: () => string;
  validator?: SignatureValidator;
  responder?: TurnResponder;
}

export interface BuiltApp {
  app: FastifyInstance;
  sessions: SessionService;
}

export async function buildApp(deps: AppDeps): Promise<BuiltApp> {
  const clock = deps.clock ?? { now: () => new Date() };
  const timers: Timers = deps.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => {
      clearTimeout(h as NodeJS.Timeout);
    },
  };
  const newId = deps.newId ?? randomUUID;
  const validator = deps.validator ?? createTwilioSignatureValidator(deps.config.twilioAuthToken);
  // Tenant comes from server configuration in CORE, never from the request (decision Q3).
  const tenant: TenantContext = { tenantId: deps.config.defaultTenantId };

  // Explicit generics stop Fastify from inferring pino's Logger type, so the instance stays a
  // plain FastifyInstance (pino's Logger satisfies FastifyBaseLogger).
  const app: FastifyInstance = Fastify<RawServerDefault, IncomingMessage, ServerResponse>({
    loggerInstance: deps.logger,
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: deps.config.trustProxy,
    // Never take request IDs from client headers.
    requestIdHeader: false,
    genReqId: () => randomUUID(),
  });
  await app.register(formbody);

  const sessions = new SessionService({
    repo: deps.repo,
    clock,
    newId,
    timers,
    logger: deps.logger,
    reconnectGraceMs: deps.config.reconnectGraceMs,
  });

  registerHealthRoutes(app, { repo: deps.repo });
  registerVoiceWebhook(app, {
    config: deps.config,
    tenant,
    validator,
    sessions,
    rateLimiter: new FixedWindowRateLimiter(deps.config.rateLimitPerMinute, 60_000, clock),
  });
  attachRelayWebSocket(app, {
    wssUrl: websocketUrl(deps.config),
    tenant,
    validator,
    sessions,
    responder: deps.responder ?? placeholderResponder,
    logger: deps.logger,
    applicationReconnect: deps.config.relay.applicationReconnect,
  });

  return { app, sessions };
}
