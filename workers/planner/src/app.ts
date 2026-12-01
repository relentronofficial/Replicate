import Fastify, { type FastifyInstance } from 'fastify';

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: process.env['NODE_ENV'] !== 'test' });
  app.get('/healthz', async () => ({ status: 'ok', service: 'planner' }));
  return app;
}
