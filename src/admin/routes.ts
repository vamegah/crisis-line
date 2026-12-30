import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { AssignmentService } from '../assignments/service.js';
import type { TenantDirectory } from '../tenancy/directory.js';
import { DraftContentSchema } from '../authoring/draft.js';
import type { AuthoringService, DraftResult } from '../authoring/service.js';
import type { AlertRecord } from '../observability/alerts.js';
import type { Metrics } from '../observability/metrics.js';
import type { RetentionService } from '../privacy/retention.js';
import { SIMULATION_LABEL, type ReportService } from '../reports/service.js';
import type { ScenarioRegistry } from '../scenarios/registry.js';
import { parseScenario, ScenarioValidationError } from '../scenarios/schema.js';
import type { ScoringService } from '../scoring/service.js';
import type { Clock } from '../simulation/session-service.js';
import type { Store } from '../store/types.js';
import type { FixedWindowRateLimiter } from '../voice/rate-limit.js';
import { authenticate, type Principal } from './auth.js';
import { can, sessionVisible, traineeScope, type Permission } from './rbac.js';

export const API_PREFIX = '/api';
/** Draft scenarios can be larger than Twilio webhook bodies. */
const VALIDATE_BODY_LIMIT = 256 * 1024;

export interface DashboardApiDeps {
  store: Store;
  clock: Clock;
  logger: Logger;
  reports: ReportService;
  scoring: ScoringService;
  retention: RetentionService;
  scenarios: ScenarioRegistry;
  /** `id@version` keys of published scenario versions (content lock). */
  publishedScenarios: ReadonlySet<string>;
  assignments: AssignmentService;
  rateLimiter: FixedWindowRateLimiter;
  /** Keyed by tenant id, checked after authentication (G4). */
  tenantRateLimiter: FixedWindowRateLimiter;
  metrics: Metrics;
  /** Calls of the tenant currently holding a concurrency slot in this process. */
  activeCalls: (tenantId: string) => number;
  recentAlerts: () => AlertRecord[];
  /** G10: effective settings for `GET /api/tenant`. */
  tenants: TenantDirectory;
  /** G11: scenario drafts. */
  authoring: AuthoringService;
}

const IdParam = z.string().regex(/^[A-Za-z0-9._@-]{1,120}$/);
const CreateDraftBody = z.union([
  z.strictObject({ from: z.string().regex(/^[a-z0-9-]{1,80}@\d+\.\d+\.\d+$/, 'must be id@version'), version: z.string().regex(/^\d+\.\d+\.\d+$/) }),
  z.strictObject({ template: z.literal('blank') }),
]);
const UpdateDraftBody = z.strictObject({ revision: z.number().int().min(1), content: DraftContentSchema });
const AssignmentBody = z.strictObject({
  cohortId: z.string().regex(/^[A-Za-z0-9._-]{1,120}$/),
  scenario: z.string().regex(/^[a-z0-9-]{1,80}@\d+\.\d+\.\d+$/, 'must be id@version'),
  dueAt: z.iso.datetime({ offset: true }),
});
const VersionParam = z.string().regex(/^\d+\.\d+\.\d+$/);

/**
 * Dashboard JSON API (R9). Every route:
 * - is rate limited per client IP,
 * - requires a valid bearer token; the tenant comes from the token, never from the request (AC9.5),
 * - checks the role permission before the handler (AC9.4),
 * - filters session data by the caller's trainee scope; out-of-scope objects return 404,
 * - returns the SIMULATION label (AC2.4) and is never cached.
 */
export function registerDashboardApi(app: FastifyInstance, deps: DashboardApiDeps): void {
  const principals = new WeakMap<FastifyRequest, Principal>();
  const principalOf = (req: FastifyRequest): Principal => {
    const p = principals.get(req);
    if (!p) throw new Error('route without authentication');
    return p;
  };
  const send = (reply: FastifyReply, code: number, body: Record<string, unknown>) =>
    reply.code(code).type('application/json').send({ label: SIMULATION_LABEL, ...body });

  void app.register(
    (api, _opts, done) => {
      api.addHook('onRequest', async (req, reply) => {
        void reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer');
        if (!deps.rateLimiter.allow(req.ip)) return send(reply, 429, { error: 'too_many_requests' });
        const p = await authenticate(deps.store, deps.clock, req.headers.authorization);
        if (!p) {
          req.log.warn('dashboard api: missing, invalid, expired or revoked token');
          return send(reply, 401, { error: 'unauthorized' });
        }
        // G4: a second limit per tenant, so one tenant cannot crowd out others from many IPs.
        if (!deps.tenantRateLimiter.allow(p.tenant.tenantId)) {
          req.log.warn('dashboard api: tenant rate limit reached');
          return send(reply, 429, { error: 'too_many_requests' });
        }
        principals.set(req, p);
        return undefined;
      });

      const guard = (permission: Permission) => async (req: FastifyRequest, reply: FastifyReply) => {
        const p = principalOf(req);
        if (!can(p, permission)) {
          req.log.warn({ userId: p.userId, role: p.role, permission }, 'dashboard api: permission denied');
          return send(reply, 403, { error: 'forbidden' });
        }
        return undefined;
      };
      const param = (req: FastifyRequest, name: string, schema = IdParam): string | undefined => {
        const raw = (req.params as Record<string, unknown> | undefined)?.[name];
        const parsed = schema.safeParse(raw);
        return parsed.success ? parsed.data : undefined;
      };

      api.get('/me', async (req, reply) => {
        const p = principalOf(req);
        const user = await deps.store.findUser(p.tenant, p.userId);
        return send(reply, 200, { userId: p.userId, role: p.role, userLabel: user?.label, traineeId: p.traineeId });
      });

      api.get('/sessions', { preHandler: guard('sessions.read') }, async (req, reply) => {
        const p = principalOf(req);
        return send(reply, 200, { sessions: await deps.reports.listSessions(p.tenant, await traineeScope(deps.store, p)) });
      });

      api.get('/sessions/:id', { preHandler: guard('sessions.read') }, async (req, reply) => {
        const p = principalOf(req);
        const id = param(req, 'id');
        const view = id === undefined ? undefined : await deps.reports.sessionView(p.tenant, await traineeScope(deps.store, p), id);
        if (!view) return send(reply, 404, { error: 'not_found' });
        return reply.code(200).type('application/json').send(view);
      });

      api.post('/sessions/:id/rescore', { preHandler: guard('scores.rescore') }, async (req, reply) => {
        const p = principalOf(req);
        const id = param(req, 'id');
        const session = id === undefined ? undefined : await deps.store.findById(p.tenant, id);
        if (!session || !sessionVisible(await traineeScope(deps.store, p), session)) return send(reply, 404, { error: 'not_found' });
        const record = await deps.scoring.scoreSession(p.tenant, session.id, { reason: 'rescore', actor: `user:${p.userId}` });
        if (!record) return send(reply, 409, { error: 'not_scorable' });
        return send(reply, 201, { scoreId: record.id, status: record.status, overallPercent: record.overallPercent, supersedes: record.supersedes });
      });

      api.get('/reports/cohort', { preHandler: guard('reports.cohort') }, async (req, reply) => {
        const p = principalOf(req);
        return reply.code(200).type('application/json').send(await deps.reports.cohortReport(p.tenant, await traineeScope(deps.store, p)));
      });

      api.get('/reports/trainees/:traineeId', { preHandler: guard('reports.trainee') }, async (req, reply) => {
        const p = principalOf(req);
        const id = param(req, 'traineeId');
        const report = id === undefined ? undefined : await deps.reports.traineeReport(p.tenant, await traineeScope(deps.store, p), id);
        if (!report) return send(reply, 404, { error: 'not_found' });
        return reply.code(200).type('application/json').send(report);
      });

      api.get('/scenarios', { preHandler: guard('scenarios.list') }, async (_req, reply) => {
        const scenarios = deps.scenarios.list().map((d) => ({
          id: d.id,
          version: d.version,
          title: d.title,
          summary: d.summary,
          published: deps.publishedScenarios.has(`${d.id}@${d.version}`),
        }));
        return send(reply, 200, { scenarios });
      });

      api.get('/scenarios/:id/:version', { preHandler: guard('scenarios.read') }, async (req, reply) => {
        const id = param(req, 'id');
        const version = param(req, 'version', VersionParam);
        const def = id === undefined || version === undefined ? undefined : deps.scenarios.get(id, version);
        if (!def) return send(reply, 404, { error: 'not_found' });
        return send(reply, 200, { published: deps.publishedScenarios.has(`${def.id}@${def.version}`), definition: def });
      });

      api.post('/scenarios/validate', { preHandler: guard('scenarios.validate'), bodyLimit: VALIDATE_BODY_LIMIT }, async (req, reply) => {
        try {
          const def = parseScenario(req.body, 'draft');
          const key = `${def.id}@${def.version}`;
          if (deps.publishedScenarios.has(key)) {
            return await send(reply, 200, {
              valid: false,
              issues: [`version ${key} is already published; published versions are never edited, use a new version`],
            });
          }
          return await send(reply, 200, { valid: true, issues: [], id: def.id, version: def.version });
        } catch (err) {
          if (err instanceof ScenarioValidationError) return send(reply, 200, { valid: false, issues: err.issues });
          throw err;
        }
      });

      api.delete('/trainees/:traineeId', { preHandler: guard('trainees.delete') }, async (req, reply) => {
        const p = principalOf(req);
        const id = param(req, 'traineeId');
        if (id === undefined) return send(reply, 404, { error: 'not_found' });
        const r = await deps.retention.deleteTrainee(p.tenant, id, `user:${p.userId}`, req.id);
        if (!r.deleted) return send(reply, r.reason === 'not_found' ? 404 : 409, { error: r.reason });
        return send(reply, 200, { deleted: true, counts: r.counts });
      });

      api.post('/assignments', { preHandler: guard('assignments.create') }, async (req, reply) => {
        const p = principalOf(req);
        const body = AssignmentBody.safeParse(req.body);
        if (!body.success) {
          return send(reply, 400, { error: 'invalid', issues: body.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) });
        }
        const [scenarioId = '', scenarioVersion = ''] = body.data.scenario.split('@');
        const r = await deps.assignments.create(p, { cohortId: body.data.cohortId, scenarioId, scenarioVersion, dueAt: new Date(body.data.dueAt) });
        if (!r.ok) return r.error === 'not_found' ? send(reply, 404, { error: 'not_found' }) : send(reply, 400, { error: 'invalid', issues: r.issues });
        // A repeat of the same assignment returns the existing one (idempotent).
        return send(reply, r.created ? 201 : 200, { assignment: r.assignment, created: r.created });
      });

      api.get('/assignments', { preHandler: guard('assignments.read') }, async (req, reply) => {
        const p = principalOf(req);
        return send(reply, 200, { assignments: await deps.assignments.list(p) });
      });

      api.get('/metrics', { preHandler: guard('metrics.read') }, async (req, reply) =>
        send(reply, 200, {
          metrics: deps.metrics.snapshot(),
          activeCalls: deps.activeCalls(principalOf(req).tenant.tenantId),
          recentAlerts: deps.recentAlerts(),
        }),
      );

      // G11 drafts (decision 0012). Saved with problems; export is a CLI step.
      const draftView = (r: Extract<DraftResult, { ok: true }>) => ({
        draft: {
          id: r.draft.id,
          revision: r.draft.revision,
          status: r.draft.status,
          updatedBy: r.draft.updatedBy,
          updatedAt: r.draft.updatedAt,
          exportedAt: r.draft.exportedAt,
          content: r.content,
        },
        check: r.check,
      });
      const draftFailure = (reply: FastifyReply, r: Exclude<DraftResult, { ok: true }>) =>
        r.error === 'invalid' ? send(reply, 400, { error: 'invalid', issues: r.issues }) : send(reply, r.error === 'conflict' ? 409 : 404, { error: r.error });

      api.get('/drafts', { preHandler: guard('drafts.read') }, async (req, reply) =>
        send(reply, 200, { drafts: await deps.authoring.list(principalOf(req)) }),
      );

      api.post('/drafts', { preHandler: guard('drafts.write') }, async (req, reply) => {
        const body = CreateDraftBody.safeParse(req.body);
        if (!body.success) return send(reply, 400, { error: 'invalid', issues: body.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) });
        const r = await deps.authoring.create(principalOf(req), body.data);
        return r.ok ? send(reply, 201, draftView(r)) : draftFailure(reply, r);
      });

      api.get('/drafts/:id', { preHandler: guard('drafts.read') }, async (req, reply) => {
        const id = param(req, 'id');
        if (id === undefined) return send(reply, 404, { error: 'not_found' });
        const r = await deps.authoring.get(principalOf(req), id);
        return r.ok ? send(reply, 200, draftView(r)) : draftFailure(reply, r);
      });

      api.put('/drafts/:id', { preHandler: guard('drafts.write'), bodyLimit: VALIDATE_BODY_LIMIT }, async (req, reply) => {
        const id = param(req, 'id');
        if (id === undefined) return send(reply, 404, { error: 'not_found' });
        const body = UpdateDraftBody.safeParse(req.body);
        if (!body.success) return send(reply, 400, { error: 'invalid', issues: body.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) });
        const r = await deps.authoring.update(principalOf(req), id, body.data.revision, body.data.content);
        return r.ok ? send(reply, 200, draftView(r)) : draftFailure(reply, r);
      });

      api.delete('/drafts/:id', { preHandler: guard('drafts.write') }, async (req, reply) => {
        const id = param(req, 'id');
        const ok = id !== undefined && (await deps.authoring.remove(principalOf(req), id));
        return ok ? send(reply, 200, { deleted: true }) : send(reply, 404, { error: 'not_found' });
      });

      // G10: the caller's own tenant only; settings are changed with the CLI (decision 0006).
      api.get('/tenant', { preHandler: guard('tenant.read') }, async (req, reply) => {
        const p = principalOf(req);
        const row = await deps.store.getTenant(p.tenant.tenantId);
        const effective = await deps.tenants.settings(p.tenant);
        return send(reply, 200, {
          tenant: {
            id: p.tenant.tenantId,
            name: row?.name,
            configured: row?.settings ?? {},
            effective: {
              retention: effective.retention,
              callLimits: effective.callLimits,
              autoEnrollCohortId: effective.autoEnrollCohortId,
              scenarioMenu: effective.menu.map((m) => `${m.id}@${m.version}`),
            },
            numbers: (await deps.store.listNumbers(p.tenant)).map((n) => n.number),
          },
        });
      });

      api.get('/audit', { preHandler: guard('audit.read') }, async (req, reply) => {
        const p = principalOf(req);
        return send(reply, 200, { entries: await deps.store.listAudit(p.tenant) });
      });

      done();
    },
    { prefix: API_PREFIX },
  );
}
