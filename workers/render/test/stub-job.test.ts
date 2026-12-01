import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

const reports: { step: string; pct: number }[] = [];
const callback = Fastify();
let progressUrl: string;
let accept = true;

beforeAll(async () => {
  callback.post('/progress', async (req, reply) => {
    reports.push(req.body as { step: string; pct: number });
    return reply.code(accept ? 204 : 409).send();
  });
  progressUrl = `${await callback.listen({ host: '127.0.0.1', port: 0 })}/progress`;
});

afterAll(() => callback.close());

const delivery = (type: string) => ({
  jobId: '0193aaaa-0000-7000-8000-000000000001',
  generationId: '0193aaaa-0000-7000-8000-000000000002',
  type,
  attempt: 1,
  progressUrl,
  input: {},
});

describe('stub render job', () => {
  it('reports its steps and succeeds', async () => {
    reports.length = 0;
    accept = true;
    const res = await buildApp({
      probeToolchain: async () => ({ ffmpeg: '7', fonts: [] }),
      stepDelayMs: 0,
    }).inject({
      method: 'POST',
      url: '/internal/jobs/render',
      payload: delivery('render'),
    });
    expect(res.statusCode).toBe(200);
    expect(reports).toEqual(
      ['cutting', 'encoding'].map((step, i, all) => ({
        step,
        pct: Math.round(((i + 1) / all.length) * 100),
      })),
    );
  });

  it('refuses job types it does not handle', async () => {
    const res = await buildApp({
      probeToolchain: async () => ({ ffmpeg: '7', fonts: [] }),
      stepDelayMs: 0,
    }).inject({
      method: 'POST',
      url: '/internal/jobs/analyze_ref',
      payload: delivery('analyze_ref'),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'UNKNOWN_JOB', retryable: false });
  });

  it('stops when the dispatcher no longer owns the job', async () => {
    accept = false;
    const res = await buildApp({
      probeToolchain: async () => ({ ffmpeg: '7', fonts: [] }),
      stepDelayMs: 0,
    }).inject({
      method: 'POST',
      url: '/internal/jobs/render',
      payload: delivery('render'),
    });
    expect(res.statusCode).toBe(409);
  });
});
