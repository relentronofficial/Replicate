import { FixtureProvider } from '@replicut/ai';
import { PlanResult, type EditPlan } from '@replicut/schemas';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { JobFailed, runPlan } from '../src/plan-job.js';
import { planInput } from './fixtures.js';

const noReport = async () => {};
const validPlan: EditPlan = {
  version: 1,
  output: { w: 1080, h: 1920, fps: 30 },
  segments: [
    {
      src: 'source',
      in: 0,
      out: 4.5,
      speed: 1,
      crop: { mode: 'face', scale: 1 },
      effects: [{ type: 'punchZoom', at: 2.1, intensity: 0.3 }],
    },
    { src: 'source', in: 4.5, out: 9, speed: 1, crop: { mode: 'face', scale: 1.15 } },
  ],
};
const outside = { ...validPlan, segments: [{ ...validPlan.segments[0]!, in: 0, out: 30 }] };

describe('model plan', () => {
  it('retries with the validator errors, falls back to the next model, then fails with PLAN_INVALID', async () => {
    const provider = new FixtureProvider(() => ({ content: JSON.stringify(outside) }));
    const err = await runPlan(planInput(), noReport, provider).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobFailed);
    expect((err as JobFailed).failure).toMatchObject({ code: 'PLAN_INVALID', retryable: false });
    expect(provider.requests.map((r) => r.model)).toEqual([
      'reason/one',
      'reason/one',
      'reason/two',
      'reason/two',
    ]);
    const retry = provider.requests[1]!.messages.at(-1)!.content as string;
    expect(retry).toContain('failed validation');
    expect(retry).toContain('segments.0: ends at 30 s, after the source (24 s)');
  });

  it('returns the model plan with the call log', async () => {
    const provider = new FixtureProvider([
      { content: JSON.stringify(outside) },
      { content: JSON.stringify(validPlan), costUsd: 0.004 },
    ]);
    const result = PlanResult.parse(await runPlan(planInput(), noReport, provider));
    expect(result.editPlan).toEqual(validPlan);
    expect(result.aiCalls.map((c) => [c.promptRef, c.ok])).toEqual([
      ['edit-plan@1', false],
      ['edit-plan@1', true],
    ]);
  });

  it('labels beats with the fast model when the source has none', async () => {
    const input = planInput();
    input.contentDna.beats = [];
    const labels = {
      beats: [{ beat: 'hook', s: 0, e: 3, text: 'business start', score: 0.8 }],
      keyPhrases: [],
    };
    const provider = new FixtureProvider((req) =>
      req.model.startsWith('fast')
        ? { content: JSON.stringify(labels) }
        : { content: JSON.stringify(validPlan) },
    );
    const result = await runPlan(input, noReport, provider);
    expect(result.contentDna.beats).toEqual(labels.beats);
  });
});

describe('offline mode', () => {
  it('plans without a model', async () => {
    const result = await runPlan(planInput(), noReport, null);
    expect(result.aiCalls).toEqual([]);
    expect(result.editPlan.segments.length).toBeGreaterThan(0);
  });
});

describe('plan endpoint', () => {
  const steps: string[] = [];
  const callback = Fastify();
  let progressUrl: string;
  beforeAll(async () => {
    callback.post('/p', async (req, reply) => {
      steps.push((req.body as { step: string }).step);
      return reply.code(204).send();
    });
    progressUrl = `${await callback.listen({ host: '127.0.0.1', port: 0 })}/p`;
  });
  afterAll(() => callback.close());

  const delivery = (input: unknown) => ({
    jobId: '0193aaaa-0000-7000-8000-000000000001',
    generationId: '0193aaaa-0000-7000-8000-000000000002',
    type: 'plan',
    attempt: 1,
    progressUrl,
    input,
  });

  it('runs a plan job and reports progress', async () => {
    const res = await buildApp({ providerFactory: () => null }).inject({
      method: 'POST',
      url: '/internal/jobs/plan',
      payload: delivery(planInput()),
    });
    expect(res.statusCode).toBe(200);
    expect(PlanResult.safeParse(res.json()).success).toBe(true);
    expect(steps).toEqual(['mapping_style', 'finding_beats', 'writing_plan', 'writing_plan']);
  });

  it('rejects invalid input and other job types', async () => {
    const app = buildApp({ providerFactory: () => null });
    expect(
      (
        await app.inject({ method: 'POST', url: '/internal/jobs/plan', payload: delivery({}) })
      ).json(),
    ).toMatchObject({ code: 'BAD_INPUT' });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/internal/jobs/render',
          payload: { ...delivery({}), type: 'render' },
        })
      ).statusCode,
    ).toBe(404);
  });
});
