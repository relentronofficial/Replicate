import Fastify, { type FastifyInstance } from 'fastify';
import { registerProblemHandlers } from './problem.js';
import { registerGenerationRoutes, type GenerationDeps } from './routes/generations.js';
import { registerMusicRoutes } from './routes/music.js';
import { registerUploadRoutes, type UploadDeps } from './routes/uploads.js';

export interface AppDeps {
  /** Resolves when the database answers; rejects otherwise. */
  pingDb: () => Promise<void>;
  /** Upload and asset routes; omitted in tests that only need health checks. */
  uploads?: UploadDeps;
  /** Project, generation and SSE routes. */
  generations?: GenerationDeps;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: process.env['NODE_ENV'] !== 'test' });
  registerProblemHandlers(app);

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

  if (deps.uploads) {
    registerUploadRoutes(app, deps.uploads);
    registerMusicRoutes(app, { db: deps.uploads.db, storage: deps.uploads.storage });
  }
  if (deps.generations) registerGenerationRoutes(app, deps.generations);

  return app;
}
