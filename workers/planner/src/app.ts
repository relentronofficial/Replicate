import Fastify, { type FastifyInstance } from 'fastify';
import { registerStubJob } from './stub-job.js';

export function buildApp(opts: { stepDelayMs?: number } = {}): FastifyInstance {
  const app = Fastify({ logger: process.env['NODE_ENV'] !== 'test' });
  app.get('/healthz', async () => ({ status: 'ok', service: 'planner' }));
  registerStubJob(app, 'plan', ['mapping_style', 'writing_plan'], opts.stepDelayMs ?? 500);
  return app;
}
