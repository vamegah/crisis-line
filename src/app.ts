import { randomBytes, randomUUID } from 'node:crypto';
import { Alerter, alertForEndReason } from './observability/alerts.js';
import { FieldCipher, withFieldEncryption } from './privacy/encryption.js';
import { Metrics } from './observability/metrics.js';
import { CallLimiter } from './voice/call-limits.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import formbody from '@fastify/formbody';
import Fastify, { LogController, type FastifyInstance, type RawServerDefault } from 'fastify';
import type { Logger } from 'pino';
import type { AppConfig } from './config/env.js';
import { createTwilioSignatureValidator, type SignatureValidator } from './adapters/twilio/signature.js';
import type { DialogueModel } from './characters/dialogue-types.js';
import type { PersonaRegistry } from './characters/persona.js';
import { ConsentService } from './consent/service.js';
import { HandoffController } from './handoffs/controller.js';
import { ConversationMemory } from './memory/conversation.js';
import { TranscriptService } from './memory/transcript.js';
import { trainingNotice } from './safety/notices.js';
import { PastCallsService } from './simulation/past-calls-service.js';
import { TwilioVoiceTokenSigner } from './adapters/twilio/access-token.js';
import { registerBrowserCall } from './voice/browser-call.js';
import { RetentionService } from './privacy/retention.js';
import { callerKey } from './privacy/trainee-key.js';
import type { RubricRegistry } from './scoring/rubric.js';
import { registerDashboardUi } from './admin/dashboard.js';
import { registerDashboardApi } from './admin/routes.js';
import { ReportService } from './reports/service.js';
import { ScoringService } from './scoring/service.js';
import type { ScenarioRegistry } from './scenarios/registry.js';
import { DialogueService } from './simulation/dialogue-service.js';
import { ScenarioService } from './simulation/scenario-service.js';
import { SessionService, type Clock, type Timers } from './simulation/session-service.js';
import type { Store, TenantContext } from './store/types.js';
import { registerHealthRoutes } from './voice/health.js';
import { FailureCounter, FixedWindowRateLimiter } from './voice/rate-limit.js';
import { AssignmentService } from './assignments/service.js';
import { AuthoringService } from './authoring/service.js';
import { CallSetup } from './voice/call-setup.js';
import { TenantDirectory, type MenuEntry } from './tenancy/directory.js';
import { registerVoiceWebhook, websocketUrl } from './voice/webhook.js';
import { attachRelayWebSocket } from './voice/ws.js';

/** Twilio webhook bodies are small; this caps memory use from oversized requests. */
const BODY_LIMIT_BYTES = 16 * 1024;

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  store: Store;
  registry: ScenarioRegistry;
  personas: PersonaRegistry;
  rubrics: RubricRegistry;
  /** `id@version` keys of published scenario versions, from the content lock. */
  publishedScenarios: ReadonlySet<string>;
  model: DialogueModel;
  clock?: Clock;
  timers?: Timers;
  newId?: () => string;
  validator?: SignatureValidator;
  metrics?: Metrics;
}

export interface BuiltApp {
  app: FastifyInstance;
  /** The store as the app uses it: transcripts and summaries decrypted on read (G9). */
  store: Store;
  sessions: SessionService;
  scenarios: ScenarioService;
  dialogue: DialogueService;
  memory: ConversationMemory;
  handoffs: HandoffController;
  consent: ConsentService;
  transcripts: TranscriptService;
  retention: RetentionService;
  scoring: ScoringService;
  metrics: Metrics;
  limiter: CallLimiter;
  alerter: Alerter;
  assignments: AssignmentService;
  tenants: TenantDirectory;
}

export class MissingDefaultScenarioError extends Error {
  constructor(id: string, version: string) {
    super(`default scenario ${id}@${version} is not in the scenario registry`);
    this.name = 'MissingDefaultScenarioError';
  }
}

export class InvalidScenarioMenuError extends Error {
  constructor(entry: string, why: string) {
    super(`SCENARIO_MENU entry ${entry} ${why}`);
    this.name = 'InvalidScenarioMenuError';
  }
}

/** G13: failed PIN entries allowed per caller key per hour before the PIN step is skipped. */
export const PIN_FAILURES_PER_HOUR = 10;

export async function buildApp(deps: AppDeps): Promise<BuiltApp> {
  const { config } = deps;
  const defaultDef = deps.registry.get(config.defaultScenario.id, config.defaultScenario.version);
  if (!defaultDef) throw new MissingDefaultScenarioError(config.defaultScenario.id, config.defaultScenario.version);
  // G6: every menu entry must be a loaded, published scenario version.
  const menu: MenuEntry[] = config.scenarioMenu.map((m) => {
    const key = `${m.id}@${m.version}`;
    const def = deps.registry.get(m.id, m.version);
    if (!def) throw new InvalidScenarioMenuError(key, 'is not in the scenario registry');
    if (config.scenarioMenu.length > 1 && !deps.publishedScenarios.has(key)) throw new InvalidScenarioMenuError(key, 'is not published');
    return { id: m.id, version: m.version, title: def.title };
  });
  const clock = deps.clock ?? { now: () => new Date() };
  const timers: Timers = deps.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => {
      clearTimeout(h as NodeJS.Timeout);
    },
  };
  const newId = deps.newId ?? randomUUID;
  // G9: transcript text and summaries are encrypted before they reach the store, on every path.
  const store = withFieldEncryption(deps.store, new FieldCipher(config.encryption.active, config.encryption.previous));
  const validator = deps.validator ?? createTwilioSignatureValidator(config.twilioAuthToken);
  // G10: the tenant of a call comes from the dialed number, then from the call's session; never
  // from a request field. Settings fall back to the environment (decision 0011).
  const tenants = new TenantDirectory({
    store,
    config,
    registry: deps.registry,
    publishedScenarios: deps.publishedScenarios,
    defaultMenu: menu,
    logger: deps.logger,
  });

  // Explicit generics stop Fastify from inferring pino's Logger type, so the instance stays a
  // plain FastifyInstance (pino's Logger satisfies FastifyBaseLogger).
  const app: FastifyInstance = Fastify<RawServerDefault, IncomingMessage, ServerResponse>({
    loggerInstance: deps.logger,
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: config.trustProxy,
    // Never take request IDs from client headers. The request id is the request's correlation ID.
    requestIdHeader: false,
    genReqId: () => `req-${randomUUID()}`,
    logController: new LogController({ requestIdLogLabel: 'correlationId' }),
  });
  await app.register(formbody);

  const metrics = deps.metrics ?? new Metrics();
  const alerter = new Alerter({ logger: deps.logger, clock, metrics });
  const limiter = new CallLimiter({
    perCaller: config.callLimits.perCaller,
    perTenant: config.callLimits.perTenant,
    // A slot never outlives the longest possible call plus a margin, even if the end is missed.
    staleAfterMs: (config.maxCallDurationMs > 0 ? config.maxCallDurationMs : 4 * 60 * 60 * 1000) + 5 * 60 * 1000,
    clock,
  });
  // Counting key for concurrent calls. With the trainee secret it is the trainee caller key;
  // otherwise an HMAC with a random per-process salt. Never the raw number.
  const processSalt = randomBytes(32).toString('hex');
  const callerKeyFor = (from: string | undefined): string | undefined =>
    from === undefined ? undefined : callerKey(config.traineeKeySecret ?? processSalt, from);

  const scoring = new ScoringService({
    repo: store,
    scenarios: deps.registry,
    rubrics: deps.rubrics,
    clock,
    newId,
    logger: deps.logger,
  });
  const sessions = new SessionService({
    repo: store,
    clock,
    newId,
    timers,
    logger: deps.logger,
    reconnectGraceMs: config.reconnectGraceMs,
    defaultScenario: config.defaultScenario,
    // Free the call slot and score every finished session. Failures are logged and never affect the call.
    onSessionEnded: (ctx, session) => {
      limiter.release(session.id);
      metrics.increment('sessions_ended');
      const kind = alertForEndReason(session.endReason);
      if (kind) {
        alerter.raise(kind, { correlationId: session.correlationId, sessionId: session.id, detail: `session ended: ${session.endReason ?? ''}` });
      }
      scoring
        .scoreSession(ctx, session.id, { reason: 'session_end' })
        .then((record) => {
          if (!record) {
            alerter.raise('scoring_failed', { correlationId: session.correlationId, sessionId: session.id, detail: 'no applicable rubric' });
          }
        })
        .catch((err: unknown) => {
          deps.logger.error({ err, correlationId: session.correlationId, sessionId: session.id }, 'scoring failed');
          alerter.raise('scoring_failed', {
            correlationId: session.correlationId,
            sessionId: session.id,
            detail: err instanceof Error ? err.name : 'error',
          });
        });
    },
  });
  const scenarios = new ScenarioService({ registry: deps.registry, events: store, clock, logger: deps.logger });
  const memory = new ConversationMemory();
  const transcripts = new TranscriptService({ repo: store, clock, logger: deps.logger });
  const consent = new ConsentService({ repo: store, clock, logger: deps.logger, maxUnclearAnswers: 1 });
  const retention = new RetentionService({
    repo: store,
    clock,
    logger: deps.logger,
    // G10: each tenant's own retention days, falling back to the environment.
    policyFor: async (ctx) => (await tenants.settings(ctx)).retention,
  });
  const handoffs = new HandoffController({
    scenarios,
    sessions,
    personas: deps.personas,
    memory,
    transcripts,
    timers,
    logger: deps.logger,
    timeoutMs: config.handoffTimeoutMs,
  });
  const dialogue = new DialogueService({
    handoffs,
    scenarios,
    personas: deps.personas,
    model: deps.model,
    memory,
    logger: deps.logger,
    modelTimeoutMs: config.modelTimeoutMs,
    maxConsecutiveFailures: config.modelMaxConsecutiveFailures,
    transcripts,
    streaming: config.dialogueStreaming,
    modelTurnMaxMs: config.modelTurnMaxMs,
    ...(config.pastCallMemory ? { pastCalls: new PastCallsService(store) } : {}),
  });
  const secret = config.traineeKeySecret;
  /** Trainees are per tenant: the same phone is a different trainee in each tenant (G10). */
  const traineeFor = async (tenant: TenantContext, from: string | undefined): Promise<string | undefined> => {
    if (secret === undefined || from === undefined) return undefined;
    const key = callerKey(secret, from);
    if (key === undefined) return undefined;
    const trainee = await store.getOrCreateTrainee(tenant, { callerKey: key, newId: newId(), now: clock.now().toISOString() });
    await autoEnroll(tenant, trainee.id);
    return trainee.id;
  };
  /**
   * Decision 0008: optionally put every caller's trainee into one cohort, so a trainer token
   * (judges) sees calls right away. Off unless the tenant setting or, for the default tenant,
   * AUTO_ENROLL_COHORT_ID is set (G10). A failure is logged and never blocks the call.
   */
  const autoEnroll = async (tenant: TenantContext, traineeId: string): Promise<void> => {
    const cohortId = (await tenants.settings(tenant)).autoEnrollCohortId;
    if (cohortId === undefined) return;
    const correlationId = `job-enroll-${randomUUID()}`;
    try {
      const members = await store.listCohortMembers(tenant, cohortId);
      if (members.some((m) => m.kind === 'trainee' && m.memberId === traineeId)) return;
      await store.addCohortMember(tenant, { cohortId, kind: 'trainee', memberId: traineeId });
      await store.appendAudit(tenant, {
        actor: 'system:auto-enroll',
        action: 'cohort.member_added',
        target: `cohort:${cohortId}`,
        details: JSON.stringify({ kind: 'trainee', memberId: traineeId }),
        correlationId,
        at: clock.now().toISOString(),
      });
    } catch (err) {
      deps.logger.warn({ err, correlationId, cohortId, tenantId: tenant.tenantId }, 'auto-enroll into cohort failed; call continues');
    }
  };

  registerHealthRoutes(app, { repo: store });
  const reports = new ReportService({ repo: store, scenarios: deps.registry, scoring });
  const assignments = new AssignmentService({
    store,
    scenarios: deps.registry,
    publishedScenarios: deps.publishedScenarios,
    assignableFor: async (ctx) => (await tenants.settings(ctx)).assignable,
    clock,
    newId,
  });
  const pinFailures = new FailureCounter(PIN_FAILURES_PER_HOUR, 3_600_000, clock);
  registerDashboardApi(app, {
    store: store,
    clock,
    logger: deps.logger,
    reports,
    scoring,
    retention,
    scenarios: deps.registry,
    publishedScenarios: deps.publishedScenarios,
    assignments,
    rateLimiter: new FixedWindowRateLimiter(config.dashboardRateLimitPerMinute, 60_000, clock),
    tenantRateLimiter: new FixedWindowRateLimiter(config.dashboardTenantRateLimitPerMinute, 60_000, clock),
    metrics,
    activeCalls: (tenantId) => limiter.active(tenantId),
    recentAlerts: () => alerter.recent(),
    tenants,
    authoring: new AuthoringService({
      store,
      registry: deps.registry,
      personas: deps.personas,
      rubrics: deps.rubrics,
      publishedScenarios: deps.publishedScenarios,
      clock,
      newId,
    }),
  });
  registerDashboardUi(app);
  // Decision 0018: browser calling, only when every setting is present.
  if (config.browserCall) {
    registerBrowserCall(app, {
      passcode: config.browserCall.passcode,
      signer: new TwilioVoiceTokenSigner(config.browserCall),
      rateLimiter: new FixedWindowRateLimiter(5, 60_000, clock),
      failures: new FailureCounter(50, 60 * 60_000, clock),
    });
  }
  registerVoiceWebhook(app, {
    config,
    tenants,
    validator,
    sessions,
    handoffs,
    rateLimiter: new FixedWindowRateLimiter(config.rateLimitPerMinute, 60_000, clock),
    openingVoice: (session) => {
      const def = deps.registry.get(session.scenarioId, session.scenarioVersion);
      const persona = def ? deps.personas.get(def.id, def.version, def.initialCharacter) : undefined;
      return persona?.voice ?? {};
    },
    traineeFor,
    limiter,
    callerKeyFor,
    setup: (connect) =>
      new CallSetup({
        publicBaseUrl: config.publicBaseUrl,
        pinEntryEnabled: config.pinEntryEnabled,
        sessions,
        pins: store,
        assignments,
        traineeFor,
        callerKeyFor,
        pinFailures,
        connect,
        notice: trainingNotice(config.pastCallMemory),
      }),
    metrics,
  });
  attachRelayWebSocket(app, {
    wssUrl: websocketUrl(config),
    tenant: (callSid) => tenants.forCall(callSid),
    validator,
    sessions,
    dialogue,
    logger: deps.logger,
    timers,
    applicationReconnect: config.relay.applicationReconnect,
    safetyEndDelayMs: config.safetyEndDelayMs,
    silenceTimeoutMs: config.silenceTimeoutMs,
    silenceMaxPrompts: config.silenceMaxPrompts,
    handoffs,
    handoffEndDelayMs: config.handoffEndDelayMs,
    consent,
    metrics,
    maxCallDurationMs: config.maxCallDurationMs,
    clock,
  });

  if (config.purgeIntervalMs > 0) {
    // G10: every tenant with a row, plus the default tenant, each with its own retention days.
    const stopPurge = retention.scheduleAll(() => tenants.all(), timers, config.purgeIntervalMs);
    app.addHook('onClose', (_instance, done) => {
      stopPurge();
      done();
    });
  }
  if (secret === undefined) deps.logger.warn('TRAINEE_KEY_SECRET not set: calls are not linked to trainees');
  if (config.autoEnrollCohortId !== undefined) {
    deps.logger.warn({ cohortId: config.autoEnrollCohortId }, 'AUTO_ENROLL_COHORT_ID set: every caller joins this cohort');
  }

  deps.logger.info({ model: deps.model.name }, 'dialogue model configured');
  if (config.pinEntryEnabled) deps.logger.info('PIN_ENTRY_ENABLED: callers are asked for an optional trainee PIN');
  return { app, store, sessions, scenarios, dialogue, memory, handoffs, consent, transcripts, retention, scoring, metrics, limiter, alerter, assignments, tenants };
}
