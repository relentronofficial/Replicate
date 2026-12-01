import Fastify, { type FastifyInstance } from 'fastify';
import { registerStubJob } from './stub-job.js';
import type { Toolchain } from './toolchain.js';

export interface AppDeps {
  probeToolchain: () => Promise<Toolchain>;
  stepDelayMs?: number;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: process.env['NODE_ENV'] !== 'test' });

  /** Healthy only when ffmpeg and the caption fonts are installed. */
  app.get('/healthz', async (_req, reply) => {
    try {
      return { status: 'ok', service: 'render', ...(await deps.probeToolchain()) };
    } catch (err) {
      app.log.error({ err }, 'render toolchain check failed');
      return reply.code(503).send({ status: 'unavailable', service: 'render' });
    }
  });

  registerStubJob(app, 'render', ['cutting', 'encoding'], deps.stepDelayMs ?? 500);
  return app;
}
