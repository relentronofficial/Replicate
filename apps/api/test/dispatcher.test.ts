import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  assets,
  createDb,
  jobEvents,
  projects,
  references,
  runMigrations,
  seed,
} from '@replicut/db';
import { Dispatcher, JobQueue, Pipeline, httpJobHandler } from '@replicut/queue';
import { JobDelivery } from '@replicut/schemas';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDispatcherApp } from '../src/dispatcher/app.js';

let container: StartedPostgreSqlContainer;
let handle: ReturnType<typeof createDb>;
let queue: JobQueue;
let pipeline: Pipeline;
let dispatcherApp: FastifyInstance;
let callbackUrl: string;
let worker: FastifyInstance;
let workerUrl: string;
const deliveries: JobDelivery[] = [];
let workerMode: 'ok' | 'fail' = 'ok';

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  handle = createDb(container.getConnectionUri(), 4);
  await runMigrations(handle.db);
  await seed(handle.db);
  queue = new JobQueue(handle.db, { backoffMs: () => 0 });
  pipeline = new Pipeline(handle.db, queue);
  dispatcherApp = buildDispatcherApp(queue);
  callbackUrl = await dispatcherApp.listen({ host: '127.0.0.1', port: 0 });

  // A fake worker speaking the push protocol: report one step via the callback, then answer.
  worker = Fastify();
  worker.post('/internal/jobs/:type', async (req, reply) => {
    const delivery = JobDelivery.parse(req.body);
    deliveries.push(delivery);
    if (workerMode === 'fail') {
      return reply.code(422).send({ code: 'UNSUPPORTED_CODEC', message: 'no', retryable: false });
    }
    const res = await fetch(delivery.progressUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ step: `${delivery.type}_step`, pct: 100 }),
    });
    expect(res.status).toBe(204);
    return { ok: true };
  });
  workerUrl = await worker.listen({ host: '127.0.0.1', port: 0 });
});

afterAll(async () => {
  await worker?.close();
  await dispatcherApp?.close();
  await handle?.pool.end();
  await container?.stop();
});

async function newGeneration() {
  const db = handle.db;
  const asset = async (kind: 'reference' | 'source') =>
    (
      await db
        .insert(assets)
        .values({
          workspaceId: LOCAL_WORKSPACE_ID,
          kind,
          gcsPath: `gs://b/${kind}`,
          status: 'ready',
        })
        .returning()
    )[0]!.id;
  const [ref] = await db
    .insert(references)
    .values({ workspaceId: LOCAL_WORKSPACE_ID, assetId: await asset('reference') })
    .returning();
  const [project] = await db
    .insert(projects)
    .values({
      workspaceId: LOCAL_WORKSPACE_ID,
      referenceId: ref!.id,
      sourceAssetId: await asset('source'),
      createdBy: LOCAL_USER_ID,
    })
    .returning();
  return pipeline.createGeneration({ workspaceId: LOCAL_WORKSPACE_ID, projectId: project!.id });
}

const httpHandlers = () => {
  const h = httpJobHandler({ workerUrl, callbackUrl, timeoutMs: 5000 });
  return { analyze_ref: h, analyze_src: h, plan: h, render: h };
};

describe('dispatcher over HTTP', () => {
  it('pushes each stage to the worker and records its progress callbacks', async () => {
    deliveries.length = 0;
    workerMode = 'ok';
    const gen = await newGeneration();
    await new Dispatcher(queue, pipeline, httpHandlers()).drain();

    expect(deliveries.map((d) => [d.type, d.attempt])).toEqual([
      ['analyze_ref', 1],
      ['analyze_src', 1],
      ['plan', 1],
      ['render', 1],
    ]);
    expect(deliveries.every((d) => d.generationId === gen.id)).toBe(true);
    const steps = await handle.db.select({ step: jobEvents.step }).from(jobEvents);
    expect(steps.map((s) => s.step)).toEqual(
      expect.arrayContaining(['analyze_ref_step', 'render_step']),
    );
  });

  it('fails the generation with the worker’s error code', async () => {
    workerMode = 'fail';
    const gen = await newGeneration();
    await new Dispatcher(queue, pipeline, httpHandlers()).drain();
    const [row] = await handle.db.query.generations.findMany({
      where: (g, { eq }) => eq(g.id, gen.id),
    });
    expect(row).toMatchObject({ status: 'failed', errorCode: 'UNSUPPORTED_CODEC' });
  });

  it('retries when the worker cannot be reached', async () => {
    const gen = await newGeneration();
    const unreachable = httpJobHandler({
      workerUrl: 'http://127.0.0.1:1',
      callbackUrl,
      timeoutMs: 1000,
    });
    await new Dispatcher(queue, pipeline, { analyze_ref: unreachable }).drain();
    const [job] = await handle.db.query.jobs.findMany({
      where: (j, { eq }) => eq(j.generationId, gen.id),
    });
    expect(job).toMatchObject({ status: 'failed', attempt: 3 });
    expect(job!.lastError).toMatch(/^WORKER_UNREACHABLE/);
  });

  it('rejects progress for a job that is not running', async () => {
    const res = await dispatcherApp.inject({
      method: 'POST',
      url: '/internal/jobs/0193aaaa-0000-7000-8000-000000000999/progress',
      payload: { step: 'x', pct: 10 },
    });
    expect(res.statusCode).toBe(409);
  });

  it('rejects a malformed progress report', async () => {
    const res = await dispatcherApp.inject({
      method: 'POST',
      url: '/internal/jobs/0193aaaa-0000-7000-8000-000000000999/progress',
      payload: { step: '', pct: 150 },
    });
    expect(res.statusCode).toBe(422);
  });
});
