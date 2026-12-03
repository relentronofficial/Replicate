import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  LOCAL_WORKSPACE_ID,
  assets,
  createDb,
  generations,
  runMigrations,
  seed,
} from '@replicut/db';
import { eq } from 'drizzle-orm';
import type { ObjectStorage } from '../src/storage/object-storage.js';
import { Dispatcher, JobError, JobQueue, Pipeline, type JobHandler } from '@replicut/queue';
import {
  ProgressEvent,
  type DownloadResponse,
  type GenerationDto,
  type ProjectSummary,
  type Problem,
  type ProjectDto,
} from '@replicut/schemas';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ProgressHub } from '../src/progress/hub.js';

const base = `/v1/workspaces/${LOCAL_WORKSPACE_ID}`;
let container: StartedPostgreSqlContainer;
let handle: ReturnType<typeof createDb>;
let hub: ProgressHub;
let app: FastifyInstance;
let baseUrl: string;
let pipeline: Pipeline;
let queue: JobQueue;

/** Only read URLs are needed here. */
const fakeStorage = {
  createReadUrl: async (ref: { bucket: string; key: string }) =>
    `http://storage.test/${ref.bucket}/${ref.key}`,
} as unknown as ObjectStorage;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  handle = createDb(container.getConnectionUri(), 4);
  await runMigrations(handle.db);
  await seed(handle.db);
  queue = new JobQueue(handle.db, { backoffMs: () => 0 });
  pipeline = new Pipeline(handle.db, queue);
  hub = new ProgressHub(container.getConnectionUri());
  await hub.start();
  app = buildApp({
    pingDb: async () => {},
    generations: { db: handle.db, pipeline, hub, heartbeatMs: 50, storage: fakeStorage },
  });
  baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
});

afterAll(async () => {
  await app?.close();
  await hub?.stop();
  await handle?.pool.end();
  await container?.stop();
});

async function readyAsset(kind: 'reference' | 'source', status: 'ready' | 'uploaded' = 'ready') {
  const [row] = await handle.db
    .insert(assets)
    .values({ workspaceId: LOCAL_WORKSPACE_ID, kind, gcsPath: `gs://b/${kind}`, status })
    .returning();
  return row!.id;
}

async function createProject(): Promise<ProjectDto> {
  const res = await app.inject({
    method: 'POST',
    url: `${base}/projects`,
    payload: {
      referenceAssetId: await readyAsset('reference'),
      sourceAssetId: await readyAsset('source'),
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json<ProjectDto>();
}

async function createGeneration(projectId: string): Promise<GenerationDto> {
  const res = await app.inject({
    method: 'POST',
    url: `${base}/projects/${projectId}/generations`,
    payload: {},
  });
  expect(res.statusCode).toBe(202);
  return res.json<GenerationDto>();
}

/** Reads an SSE stream to its end, parsing each `data:` line as a ProgressEvent. */
async function readEvents(generationId: string, onOpen?: () => void): Promise<ProgressEvent[]> {
  const res = await fetch(`${baseUrl}${base}/generations/${generationId}/events`);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  onOpen?.();
  const text = await res.text(); // the server ends the stream after the terminal event
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => ProgressEvent.parse(JSON.parse(line.slice(6))));
}

const slowStub =
  (steps: string[]): JobHandler =>
  async (_job, report) => {
    for (const [i, step] of steps.entries()) {
      await new Promise((r) => setTimeout(r, 10));
      await report(step, Math.round(((i + 1) / steps.length) * 100));
    }
  };

const stubs = {
  analyze_ref: slowStub(['sampling_frames', 'detecting_cuts']),
  analyze_src: slowStub(['transcribing']),
  plan: slowStub(['writing_plan']),
  render: slowStub(['encoding']),
};

describe('projects', () => {
  it('creates a project from a ready reference and source', async () => {
    const project = await createProject();
    expect(project.title).toBeNull();
  });

  it('refuses an upload that is not ready yet', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `${base}/projects`,
      payload: {
        referenceAssetId: await readyAsset('reference', 'uploaded'),
        sourceAssetId: await readyAsset('source'),
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json<Problem>().code).toBe('INVALID_STATE');
  });

  it('refuses a source used as the reference', async () => {
    const source = await readyAsset('source');
    const res = await app.inject({
      method: 'POST',
      url: `${base}/projects`,
      payload: { referenceAssetId: source, sourceAssetId: source },
    });
    expect(res.statusCode).toBe(422);
  });
});

describe('project music (engine 7)', () => {
  it('defaults to matching the reference, and changes to Instagram or none', async () => {
    const project = await createProject();
    expect(project.music).toEqual({ mode: 'match' });
    const patch = (music: object) =>
      app.inject({ method: 'PATCH', url: `${base}/projects/${project.id}`, payload: { music } });

    const insta = await patch({ mode: 'instagram' });
    expect(insta.statusCode).toBe(200);
    expect(insta.json<ProjectDto>().music).toEqual({ mode: 'instagram' });
    const gen = await createGeneration(project.id);
    expect(gen.music).toEqual({ choice: { mode: 'instagram' }, track: null, reference: null });

    // A track that is not in the library is refused.
    const missing = await patch({ mode: 'track', trackId: '0193aaaa-0000-7000-8000-00000000dead' });
    expect(missing.statusCode).toBe(422);
    expect((await patch({ mode: 'loud' })).statusCode).toBe(422);
  });
});

describe('generations', () => {
  it('queues version 1 and reports progress through GET', async () => {
    const project = await createProject();
    const gen = await createGeneration(project.id);
    expect(gen).toMatchObject({
      version: 1,
      status: 'queued',
      step: 'queued',
      pct: 0,
      errorCode: null,
    });

    await new Dispatcher(queue, pipeline, stubs).drain();
    const done = (
      await app.inject({ method: 'GET', url: `${base}/generations/${gen.id}` })
    ).json<GenerationDto>();
    expect(done).toMatchObject({ status: 'completed', pct: 100, step: 'completed' });
    expect(done.completedAt).not.toBeNull();
  });

  it('answers 404 for an unknown project or generation', async () => {
    const unknown = '0193aaaa-0000-7000-8000-000000000999';
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `${base}/projects/${unknown}/generations`,
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: `${base}/generations/${unknown}` })).statusCode,
    ).toBe(404);
  });
});

describe('SSE progress stream', () => {
  it('streams step events and ends with completed', async () => {
    const gen = await createGeneration((await createProject()).id);
    const dispatcher = new Dispatcher(queue, pipeline, stubs);
    let running: Promise<number> | undefined;
    const events = await readEvents(gen.id, () => {
      running = dispatcher.drain();
    });
    await running;

    expect(events[0]).toMatchObject({ type: 'progress', phase: 'queued', step: 'queued', pct: 0 });
    expect(events.at(-1)).toMatchObject({ type: 'completed', phase: 'completed', pct: 100 });
    const steps = events.flatMap((e) => (e.type === 'progress' ? [e.step] : []));
    expect(steps).toEqual([
      'queued',
      'sampling_frames',
      'detecting_cuts',
      'transcribing',
      'writing_plan',
      'encoding',
    ]);
    expect(events.find((e) => e.type === 'progress' && e.step === 'detecting_cuts')).toMatchObject({
      phase: 'analyzing',
      pct: 30,
      label: { en: 'Detecting cuts', 'ta-Latn': 'Cuts kandupidikkirom' },
    });
  });

  it('ends with failed and the problem code when the pipeline fails', async () => {
    const gen = await createGeneration((await createProject()).id);
    const dispatcher = new Dispatcher(queue, pipeline, {
      ...stubs,
      plan: () =>
        Promise.reject(
          new JobError({ code: 'PLAN_INVALID', message: 'no valid plan', retryable: false }),
        ),
    });
    let running: Promise<number> | undefined;
    const events = await readEvents(gen.id, () => {
      running = dispatcher.drain();
    });
    await running;
    expect(events.at(-1)).toMatchObject({ type: 'failed', phase: 'failed', code: 'PLAN_INVALID' });
  });

  it('sends the terminal event at once for a finished generation', async () => {
    const gen = await createGeneration((await createProject()).id);
    await new Dispatcher(queue, pipeline, stubs).drain();
    const events = await readEvents(gen.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'completed' });
  });
});

describe('projects list and download', () => {
  it('lists projects newest first with their latest generation', async () => {
    const older = await createProject();
    const newer = await createProject();
    const gen = await createGeneration(newer.id);
    const list = (await app.inject({ method: 'GET', url: `${base}/projects` })).json<
      ProjectSummary[]
    >();
    const ids = list.map((p) => p.id);
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
    expect(list.find((p) => p.id === newer.id)?.latest).toMatchObject({
      id: gen.id,
      version: 1,
      status: 'queued',
    });
    expect(list.find((p) => p.id === older.id)?.latest).toBeNull();
  });

  it('refuses to download before the Reel is ready, then returns a read URL', async () => {
    const gen = await createGeneration((await createProject()).id);
    const early = await app.inject({
      method: 'POST',
      url: `${base}/generations/${gen.id}/download`,
    });
    expect(early.statusCode).toBe(409);

    await new Dispatcher(queue, pipeline, stubs).drain();
    const [reel] = await handle.db
      .insert(assets)
      .values({
        workspaceId: LOCAL_WORKSPACE_ID,
        kind: 'render',
        gcsPath: `gs://replicut-renders/${gen.id}.mp4`,
        status: 'ready',
        bytes: 1234,
      })
      .returning();
    await handle.db
      .update(generations)
      .set({ outputAssetId: reel!.id })
      .where(eq(generations.id, gen.id));

    const res = await app.inject({ method: 'POST', url: `${base}/generations/${gen.id}/download` });
    expect(res.statusCode).toBe(200);
    const body = res.json<DownloadResponse>();
    expect(body).toMatchObject({
      url: `http://storage.test/replicut-renders/${gen.id}.mp4`,
      bytes: 1234,
    });
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });
});
