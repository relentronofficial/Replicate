import Fastify, { type FastifyInstance } from 'fastify';
import { registerRenderJob } from './render-job.js';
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

  registerRenderJob(app, async (progressUrl) => {
    for (const [i, step] of ['cutting', 'encoding'].entries()) {
      await new Promise((r) => setTimeout(r, deps.stepDelayMs ?? 500));
      const res = await fetch(progressUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ step, pct: (i + 1) * 50 }),
      });
      if (!res.ok) return false;
    }
    return true;
  });
  return app;
}
