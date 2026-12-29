import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyInstance, type RawServerDefault } from 'fastify';
import type { Logger } from 'pino';
import type { AppConfig } from './config/env.js';
import { createTwilioSignatureValidator, type SignatureValidator } from './adapters/twilio/signature.js';
import type { ScenarioRegistry } from './scenarios/registry.js';
import { placeholderResponder, type TurnResponder } from './simulation/relay-connection.js';
import { ScenarioService } from './simulation/scenario-service.js';
import { SessionService, type Clock, type Timers } from './simulation/session-service.js';
import type { Store, TenantContext } from './store/types.js';
import { registerHealthRoutes } from './voice/health.js';
import { FixedWindowRateLimiter } from './voice/rate-limit.js';
import { registerVoiceWebhook, websocketUrl } from './voice/webhook.js';
import { attachRelayWebSocket } from './voice/ws.js';

/** Twilio webhook bodies are small; this caps memory use from oversized requests. */
const BODY_LIMIT_BYTES = 16 * 1024;

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  store: Store;
  registry: ScenarioRegistry;
  clock?: Clock;
  timers?: Timers;
  newId?: () => string;
  validator?: SignatureValidator;
  responder?: TurnResponder;
}

export interface BuiltApp {
  app: FastifyInstance;
  sessions: SessionService;
  scenarios: ScenarioService;
}

export class MissingDefaultScenarioError extends Error {
  constructor(id: string, version: string) {
    super(`default scenario ${id}@${version} is not in the scenario registry`);
    this.name = 'MissingDefaultScenarioError';
  }
}

export async function buildApp(deps: AppDeps): Promise<BuiltApp> {
  const { config } = deps;
  if (!deps.registry.get(config.defaultScenario.id, config.defaultScenario.version)) {
    throw new MissingDefaultScenarioError(config.defaultScenario.id, config.defaultScenario.version);
  }
  const clock = deps.clock ?? { now: () => new Date() };
  const timers: Timers = deps.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => {
      clearTimeout(h as NodeJS.Timeout);
    },
  };
  const newId = deps.newId ?? randomUUID;
  const validator = deps.validator ?? createTwilioSignatureValidator(config.twilioAuthToken);
  // Tenant comes from server configuration in CORE, never from the request (decision Q3).
  const tenant: TenantContext = { tenantId: config.defaultTenantId };

  // Explicit generics stop Fastify from inferring pino's Logger type, so the instance stays a
  // plain FastifyInstance (pino's Logger satisfies FastifyBaseLogger).
  const app: FastifyInstance = Fastify<RawServerDefault, IncomingMessage, ServerResponse>({
    loggerInstance: deps.logger,
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: config.trustProxy,
    // Never take request IDs from client headers.
    requestIdHeader: false,
    genReqId: () => randomUUID(),
  });
  await app.register(formbody);

  const sessions = new SessionService({
    repo: deps.store,
    clock,
    newId,
    timers,
    logger: deps.logger,
    reconnectGraceMs: config.reconnectGraceMs,
    defaultScenario: config.defaultScenario,
  });
  const scenarios = new ScenarioService({ registry: deps.registry, events: deps.store, clock, logger: deps.logger });

  registerHealthRoutes(app, { repo: deps.store });
  registerVoiceWebhook(app, {
    config,
    tenant,
    validator,
    sessions,
    rateLimiter: new FixedWindowRateLimiter(config.rateLimitPerMinute, 60_000, clock),
  });
  attachRelayWebSocket(app, {
    wssUrl: websocketUrl(config),
    tenant,
    validator,
    sessions,
    scenarios,
    responder: deps.responder ?? placeholderResponder,
    logger: deps.logger,
    timers,
    applicationReconnect: config.relay.applicationReconnect,
    safetyEndDelayMs: config.safetyEndDelayMs,
  });

  return { app, sessions, scenarios };
}
