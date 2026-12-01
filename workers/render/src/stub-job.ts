import { setTimeout as sleep } from 'node:timers/promises';
import { JobDelivery, type JobType } from '@replicut/schemas';
import type { FastifyInstance } from 'fastify';

/**
 * Pipeline skeleton (roadmap task 6): accepts a pushed job, reports each step to the
 * dispatcher's progress URL, and succeeds. Real work replaces this in later tasks.
 */
export function registerStubJob(
  app: FastifyInstance,
  type: JobType,
  steps: string[],
  stepDelayMs: number,
): void {
  app.post('/internal/jobs/:type', async (req, reply) => {
    const delivery = JobDelivery.safeParse(req.body);
    if (
      (req.params as { type?: string }).type !== type ||
      !delivery.success ||
      delivery.data.type !== type
    ) {
      return reply.code(404).send({
        code: 'UNKNOWN_JOB',
        message: `This worker handles ${type} jobs.`,
        retryable: false,
      });
    }
    for (const [i, step] of steps.entries()) {
      await sleep(stepDelayMs);
      const res = await fetch(delivery.data.progressUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ step, pct: Math.round(((i + 1) / steps.length) * 100) }),
      });
      if (!res.ok) {
        // The dispatcher no longer owns this job (e.g. it was swept); stop quietly.
        return reply
          .code(409)
          .send({ code: 'JOB_NOT_RUNNING', message: 'Job was taken back.', retryable: false });
      }
    }
    return { status: 'ok' };
  });
}
