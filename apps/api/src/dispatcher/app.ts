import type { JobQueue } from '@replicut/queue';
import { JobProgressReport } from '@replicut/schemas';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ProblemError, registerProblemHandlers } from '../problem.js';

/**
 * HTTP side of the dispatcher: workers POST progress here while they run a job. Only reachable on
 * the compose network (PRD: internal endpoints; OIDC replaces network isolation in the cloud).
 */
export function buildDispatcherApp(queue: JobQueue): FastifyInstance {
  const app = Fastify({ logger: process.env['NODE_ENV'] !== 'test' });
  registerProblemHandlers(app);

  app.get('/healthz', async () => ({ status: 'ok', service: 'dispatcher' }));

  app.post('/internal/jobs/:jobId/progress', async (req, reply) => {
    const parsedParams = z.object({ jobId: z.uuid() }).safeParse(req.params);
    if (!parsedParams.success) throw new ProblemError(404, 'NOT_FOUND');
    const body = JobProgressReport.safeParse(req.body);
    if (!body.success) throw ProblemError.fromZod(body.error);
    const recorded = await queue.progress(parsedParams.data.jobId, body.data.step, body.data.pct);
    if (!recorded) {
      throw new ProblemError(409, 'INVALID_STATE', 'The job is not running.');
    }
    return reply.code(204).send();
  });

  return app;
}
