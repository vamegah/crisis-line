import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isTerminal } from '../simulation/lifecycle.js';
import type { TenantDirectory } from '../tenancy/directory.js';
import { MENU_PATH, PIN_PATH, type CallContext, type CallSetup } from './call-setup.js';
import type { AppConfig } from '../config/env.js';
import type { SignatureValidator } from '../adapters/twilio/signature.js';
import type { HandoffController } from '../handoffs/controller.js';
import type { SessionService } from '../simulation/session-service.js';
import type { SessionRecord, TenantContext } from '../store/types.js';
import type { Metrics } from '../observability/metrics.js';
import { BUSY_MESSAGE } from '../safety/notices.js';
import type { CallLimiter } from './call-limits.js';
import { buildConversationRelayTwiml, buildHangupTwiml, buildUnavailableTwiml } from './twiml.js';
import type { FixedWindowRateLimiter } from './rate-limit.js';

export const VOICE_WEBHOOK_PATH = '/voice';
export const CONNECT_ACTION_PATH = '/voice/action';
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

type VoiceSettings = Partial<Pick<AppConfig['relay'], 'ttsProvider' | 'voice' | 'language'>>;

export interface VoiceWebhookDeps {
  config: AppConfig;
  /** G10: tenant of a call from the dialed number, then from the CallSid. */
  tenants: TenantDirectory;
  validator: SignatureValidator;
  sessions: SessionService;
  handoffs: HandoffController;
  rateLimiter: FixedWindowRateLimiter;
  /** Voice settings of the character who opens the call; empty fields fall back to config. */
  openingVoice: (session: SessionRecord) => VoiceSettings;
  /** Pseudonymous trainee id of the tenant for a caller number, or undefined when not linkable. */
  traineeFor: (tenant: TenantContext, from: string | undefined) => Promise<string | undefined>;
  limiter: CallLimiter;
  /** Key used to count a caller's concurrent calls. Never the raw number. */
  callerKeyFor: (from: string | undefined) => string | undefined;
  /** G6/G13 PIN and menu steps. Built with the Relay TwiML builder registered here. */
  setup: (connect: (session: SessionRecord, greeting: string) => string) => CallSetup;
  metrics?: Metrics;
}

const AttemptQuery = z.strictObject({ attempt: z.enum(['1', '2', '3']).transform(Number) });

/**
 * Shared checks for Twilio callbacks: rate limit, signature, CallSid shape.
 * Returns the params, or undefined after replying with an error.
 */
async function verifiedParams(
  deps: VoiceWebhookDeps,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<{ params: Record<string, string | string[]>; callSid: string } | undefined> {
  if (!deps.rateLimiter.allow(req.ip)) {
    req.log.warn('twilio callback rate limited');
    await reply.code(429).type('text/plain').send('Too Many Requests');
    return undefined;
  }
  const params = toStringParams(req.body);
  const signature = req.headers['x-twilio-signature'];
  // Twilio signs the full public URL including the query string.
  const url = `${deps.config.publicBaseUrl}${req.url}`;
  if (params === undefined || typeof signature !== 'string' || !deps.validator.isValid(signature, url, params)) {
    req.log.warn('twilio callback rejected: invalid or missing signature');
    await reply.code(403).type('text/plain').send('Forbidden');
    return undefined;
  }
  const callSid = params.CallSid;
  if (typeof callSid !== 'string' || !/^CA[0-9a-fA-F]{32}$/.test(callSid)) {
    req.log.warn('twilio callback rejected: missing or malformed CallSid');
    await reply.code(400).type('text/plain').send('Bad Request');
    return undefined;
  }
  return { params, callSid };
}

export function registerVoiceWebhook(app: FastifyInstance, deps: VoiceWebhookDeps): void {
  const actionUrl = `${deps.config.publicBaseUrl}${CONNECT_ACTION_PATH}`;
  const relayTwiml = (session: SessionRecord, greeting: string, voice: VoiceSettings) =>
    buildConversationRelayTwiml({
      websocketUrl: websocketUrl(deps.config),
      welcomeGreeting: greeting,
      relay: { ...deps.config.relay, ...definedOnly(voice) },
      parameters: { correlationId: session.correlationId },
      actionUrl,
    });
  const connect = (session: SessionRecord, greeting: string) => relayTwiml(session, greeting, deps.openingVoice(session));
  const setup = deps.setup(connect);

  /**
   * PIN and menu callbacks (G6, G13). Same checks as every Twilio callback. `Digits` is never
   * logged. A callback for a session that already started changes nothing.
   */
  const callContext = async (tenant: TenantContext): Promise<CallContext> => ({ tenant, menu: (await deps.tenants.settings(tenant)).menu });

  const setupRoute = (
    path: string,
    handle: (call: CallContext, session: SessionRecord, digits: string, attempt: number, from: string | undefined, log: FastifyBaseLogger) => Promise<string>,
  ) => {
    app.post(path, async (req, reply) => {
      const verified = await verifiedParams(deps, req, reply);
      if (!verified) return reply;
      const query = AttemptQuery.safeParse(req.query);
      if (!query.success) {
        req.log.warn('setup callback rejected: bad attempt parameter');
        return reply.code(400).type('text/plain').send('Bad Request');
      }
      const str = (k: string) => {
        const v = verified.params[k];
        return typeof v === 'string' ? v : undefined;
      };
      try {
        const tenant = await deps.tenants.forCall(verified.callSid);
        const session = tenant === undefined ? undefined : await deps.sessions.findByCallSid(tenant, verified.callSid);
        if (!tenant || !session) {
          req.log.warn('setup callback for an unknown call');
          return await reply.type('text/xml').send(buildUnavailableTwiml());
        }
        const log = req.log.child({ sessionCorrelationId: session.correlationId, sessionId: session.id });
        if (isTerminal(session.status)) return await reply.type('text/xml').send(buildHangupTwiml());
        if (session.status !== 'CREATED') {
          log.warn('setup callback after the simulation started; nothing changed');
          return await reply.type('text/xml').send(setup.repeat(session));
        }
        return await reply.type('text/xml').send(await handle(await callContext(tenant), session, str('Digits') ?? '', query.data.attempt, str('From'), log));
      } catch (err) {
        req.log.error({ err }, 'setup callback failed');
        return reply.code(200).type('text/xml').send(buildUnavailableTwiml());
      }
    });
  };
  setupRoute(PIN_PATH, (call, session, digits, attempt, from, log) => setup.onPin(call, session, digits, attempt, from, log));
  setupRoute(MENU_PATH, (call, session, digits, attempt) => setup.onMenu(call, session, digits, attempt));

  app.post(VOICE_WEBHOOK_PATH, async (req, reply) => {
    const verified = await verifiedParams(deps, req, reply);
    if (!verified) return reply;
    const fromParam = verified.params.From;
    const from = typeof fromParam === 'string' ? fromParam : undefined;
    const toParam = verified.params.To;
    let reservation: symbol | undefined;
    try {
      // G10: a repeated webhook keeps the tenant its call started with; a new call takes the
      // tenant of the dialed number (Twilio's signed `To`), or the default tenant.
      // Decision 0018: for a browser call (`From=client:...`) the page chooses `To`, so it is
      // ignored and the call goes to the browser tenant (BROWSER_TENANT_ID, else the default).
      const browserCaller = from?.startsWith('client:') === true;
      const tenant =
        (await deps.tenants.forCall(verified.callSid)) ??
        (browserCaller
          ? { tenantId: deps.config.browserCall?.tenantId ?? deps.config.defaultTenantId }
          : await deps.tenants.forNumber(typeof toParam === 'string' ? toParam : undefined));
      const settings = await deps.tenants.settings(tenant);
      // A repeated webhook for a known call is answered again without taking a new slot.
      const existing = await deps.sessions.findByCallSid(tenant, verified.callSid);
      if (!existing) {
        // Reserved synchronously, before any further await, so parallel webhooks cannot overshoot.
        const r = deps.limiter.reserve(tenant.tenantId, deps.callerKeyFor(from), settings.callLimits);
        if (!r.ok) {
          req.log.warn({ reason: r.reason }, 'voice webhook rejected: concurrent call limit');
          deps.metrics?.increment(r.reason === 'caller_busy' ? 'calls_rejected_caller_busy' : 'calls_rejected_tenant_busy');
          return await reply.code(200).type('text/xml').send(buildHangupTwiml(BUSY_MESSAGE));
        }
        reservation = r.token;
      }
      // The caller number is used only to derive a pseudonymous key; it is never stored or logged.
      // With PIN entry on, the trainee is linked after the PIN step instead (PIN takes priority).
      const traineeId = setup.pinEntryEnabled ? undefined : await deps.traineeFor(tenant, from);
      const session = await deps.sessions.registerCall(tenant, verified.callSid, traineeId === undefined ? {} : { traineeId });
      if (reservation !== undefined) deps.limiter.bind(reservation, session.id);
      req.log.info({ sessionCorrelationId: session.correlationId, sessionId: session.id, tenantId: tenant.tenantId }, 'voice webhook accepted');
      const twiml =
        session.status === 'CREATED' ? await setup.start({ tenant, menu: settings.menu }, session, from, req.log) : connect(session, setup.openingGreeting);
      return await reply.type('text/xml').send(twiml);
    } catch (err) {
      if (reservation !== undefined) deps.limiter.cancel(reservation);
      req.log.error({ err }, 'voice webhook failed to register session');
      return reply.code(200).type('text/xml').send(buildUnavailableTwiml());
    }
  });

  // Twilio requests this when a <Connect><ConversationRelay> session ends (handoff or call end).
  app.post(CONNECT_ACTION_PATH, async (req, reply) => {
    const verified = await verifiedParams(deps, req, reply);
    if (!verified) return reply;
    const str = (k: string) => {
      const v = verified.params[k];
      return typeof v === 'string' ? v : undefined;
    };
    try {
      const tenant = await deps.tenants.forCall(verified.callSid);
      if (!tenant) {
        req.log.warn('connect action for an unknown call');
        return await reply.type('text/xml').send(buildHangupTwiml());
      }
      const result = await deps.handoffs.onConnectEnded(tenant, {
        callSid: verified.callSid,
        sessionStatus: str('SessionStatus'),
        handoffData: str('HandoffData'),
      });
      req.log.info(
        { kind: result.kind, sessionStatus: str('SessionStatus'), sessionCorrelationId: result.kind === 'connect' ? result.session.correlationId : undefined },
        'connect action handled',
      );
      if (result.kind === 'connect') {
        return await reply.type('text/xml').send(relayTwiml(result.session, result.greeting, result.persona.voice));
      }
      return await reply.type('text/xml').send(buildHangupTwiml(result.message));
    } catch (err) {
      req.log.error({ err }, 'connect action failed');
      return reply.code(200).type('text/xml').send(buildHangupTwiml());
    }
  });
}
