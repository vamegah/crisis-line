import type { FastifyInstance } from 'fastify';
import type { SessionRepository } from '../store/types.js';

export function registerHealthRoutes(app: FastifyInstance, deps: { repo: SessionRepository }): void {
  // Liveness: the process is running.
  app.get('/healthz', (_req, reply) => reply.send({ status: 'ok' }));

  // Readiness: config was valid at startup (otherwise the process exits) and the store answers.
  app.get('/readyz', async (req, reply) => {
    try {
      await deps.repo.ping();
      return { status: 'ready' };
    } catch (err) {
      req.log.warn({ err }, 'readiness check failed');
      return reply.code(503).send({ status: 'not_ready' });
    }
  });
}
