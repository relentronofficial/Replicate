import Fastify, { type FastifyInstance } from 'fastify';
import {
  envProvider,
  envVideo,
  registerPlanJob,
  type ProviderFactory,
  type VideoFactory,
} from './plan-job.js';

export function buildApp(
  opts: { providerFactory?: ProviderFactory; videoFactory?: VideoFactory } = {},
): FastifyInstance {
  const app = Fastify({ logger: process.env['NODE_ENV'] !== 'test', bodyLimit: 20 * 1024 * 1024 });
  app.get('/healthz', async () => ({ status: 'ok', service: 'planner' }));
  registerPlanJob(app, opts.providerFactory ?? envProvider, opts.videoFactory ?? envVideo);
  return app;
}
