import Fastify, { type FastifyInstance } from 'fastify';

export interface AppDeps {
  /** Resolves when the database answers; rejects otherwise. */
  pingDb: () => Promise<void>;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: process.env['NODE_ENV'] !== 'test' });

  /** Liveness: the process is up. Never touches dependencies. */
  app.get('/healthz', async () => ({ status: 'ok', service: 'api' }));

  /** Readiness: the database is reachable (PRD 9.2). */
  app.get('/readyz', async (_req, reply) => {
    try {
      await deps.pingDb();
      return { status: 'ok', db: 'ok' };
    } catch (err) {
      app.log.warn({ err }, 'readiness check failed');
      return reply.code(503).send({ status: 'unavailable', db: 'unreachable' });
    }
  });

  return app;
}
