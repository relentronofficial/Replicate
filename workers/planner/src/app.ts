import Fastify, { type FastifyInstance } from 'fastify';
import { envProvider, registerPlanJob, type ProviderFactory } from './plan-job.js';

export function buildApp(opts: { providerFactory?: ProviderFactory } = {}): FastifyInstance {
  const app = Fastify({ logger: process.env['NODE_ENV'] !== 'test', bodyLimit: 20 * 1024 * 1024 });
  app.get('/healthz', async () => ({ status: 'ok', service: 'planner' }));
  registerPlanJob(app, opts.providerFactory ?? envProvider);
  return app;
}
