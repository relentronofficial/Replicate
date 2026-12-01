import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  assets,
  createDb,
  generations,
  jobEvents,
  jobs,
  projects,
  references,
  runMigrations,
  seed,
} from '@replicut/db';
import { PIPELINE_STAGES, ProgressEvent, type JobType } from '@replicut/schemas';
import { asc, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  Dispatcher,
  JobError,
  JobQueue,
  PROGRESS_CHANNEL,
  Pipeline,
  type JobHandler,
} from '../src/index.js';

let container: StartedPostgreSqlContainer;
let handle: ReturnType<typeof createDb>;
let listener: pg.Client;
const events: ProgressEvent[] = [];

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  handle = createDb(container.getConnectionUri(), 4);
  await runMigrations(handle.db);
  await seed(handle.db);
  listener = new pg.Client({ connectionString: container.getConnectionUri() });
  await listener.connect();
  listener.on('notification', (msg) => {
    events.push(ProgressEvent.parse(JSON.parse(msg.payload ?? 'null')));
  });
  await listener.query(`listen ${PROGRESS_CHANNEL}`);
});

// Each test starts with an empty queue, so a dispatcher only sees that test's jobs.
beforeEach(async () => {
  await handle.db.execute(sql`truncate ${jobEvents}, ${jobs}, ${generations} cascade`);
});

afterAll(async () => {
  await listener?.end();
  await handle?.pool.end();
  await container?.stop();
});

/** A ready reference + source and a project using them. */
async function makeProject(): Promise<string> {
  const db = handle.db;
  const asset = async (kind: 'reference' | 'source') => {
    const [row] = await db
      .insert(assets)
      .values({ workspaceId: LOCAL_WORKSPACE_ID, kind, gcsPath: `gs://b/${kind}`, status: 'ready' })
      .returning();
    return row!.id;
  };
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
  return project!.id;
}

function setup(handlers: Partial<Record<JobType, JobHandler>>, maxAttempts = 3) {
  const queue = new JobQueue(handle.db, { maxAttempts, backoffMs: () => 0 });
  const pipeline = new Pipeline(handle.db, queue);
  const dispatcher = new Dispatcher(queue, pipeline, handlers);
  return { queue, pipeline, dispatcher };
}

async function newGeneration(pipeline: Pipeline) {
  return pipeline.createGeneration({
    workspaceId: LOCAL_WORKSPACE_ID,
    projectId: await makeProject(),
  });
}

const generation = async (id: string) =>
  (await handle.db.select().from(generations).where(eq(generations.id, id)))[0]!;
const jobsOf = (generationId: string) =>
  handle.db
    .select()
    .from(jobs)
    .where(eq(jobs.generationId, generationId))
    .orderBy(asc(jobs.createdAt));

/** Stub worker: reports two steps, then succeeds. */
const stub =
  (steps: [string, string]): JobHandler =>
  async (_job, report) => {
    await report(steps[0], 50);
    await report(steps[1], 100);
  };

const stubs: Record<(typeof PIPELINE_STAGES)[number], JobHandler> = {
  analyze_ref: stub(['sampling_frames', 'detecting_cuts']),
  analyze_src: stub(['transcribing', 'finding_beats']),
  plan: stub(['mapping_style', 'writing_plan']),
  render: stub(['cutting', 'encoding']),
};

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(check()).toBe(true);
};

describe('pipeline through stub workers', () => {
  it('drives a new generation to completed, with ordered job events', async () => {
    const { pipeline, dispatcher } = setup(stubs);
    const gen = await newGeneration(pipeline);
    expect(gen).toMatchObject({ status: 'queued', version: 1 });

    expect(await dispatcher.drain()).toBe(4);

    const done = await generation(gen.id);
    expect(done.status).toBe('completed');
    expect(done.startedAt).not.toBeNull();
    expect(done.completedAt).not.toBeNull();

    const js = await jobsOf(gen.id);
    expect(js.map((j) => [j.type, j.status, j.attempt])).toEqual(
      PIPELINE_STAGES.map((t) => [t, 'succeeded', 1]),
    );

    const steps = await handle.db
      .select({ step: jobEvents.step })
      .from(jobEvents)
      .innerJoin(jobs, eq(jobs.id, jobEvents.jobId))
      .where(eq(jobs.generationId, gen.id))
      .orderBy(asc(jobEvents.id));
    expect(steps.map((s) => s.step)).toEqual([
      'sampling_frames',
      'detecting_cuts',
      'transcribing',
      'finding_beats',
      'mapping_style',
      'writing_plan',
      'cutting',
      'encoding',
    ]);

    // Browser-facing events: PRD 9.3 shape, rising overall pct, terminal `completed` last.
    await until(() => events.some((e) => e.generationId === gen.id && e.type === 'completed'));
    const mine = events.filter((e) => e.generationId === gen.id);
    expect(mine[0]).toMatchObject({ type: 'progress', phase: 'queued', pct: 0 });
    expect(mine.at(-1)).toMatchObject({ type: 'completed', phase: 'completed', pct: 100 });
    const pcts = mine.flatMap((e) => ('pct' in e ? [e.pct] : []));
    expect(pcts).toEqual([...pcts].sort((a, b) => a - b));
    expect(mine.find((e) => e.type === 'progress' && e.step === 'detecting_cuts')).toMatchObject({
      phase: 'analyzing',
      label: { en: 'Detecting cuts', 'ta-Latn': 'Cuts kandupidikkirom' },
    });
  });

  it('numbers versions per project', async () => {
    const { pipeline } = setup(stubs);
    const projectId = await makeProject();
    const a = await pipeline.createGeneration({ workspaceId: LOCAL_WORKSPACE_ID, projectId });
    const b = await pipeline.createGeneration({ workspaceId: LOCAL_WORKSPACE_ID, projectId });
    expect([a.version, b.version]).toEqual([1, 2]);
  });
});

describe('idempotency', () => {
  it('runs the work once when the same job is delivered twice', async () => {
    let calls = 0;
    const { pipeline, dispatcher } = setup({
      ...stubs,
      analyze_ref: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 50));
      },
    });
    const gen = await newGeneration(pipeline);
    const [first] = await jobsOf(gen.id);

    const results = await Promise.all([
      dispatcher.deliver(first!.id),
      dispatcher.deliver(first!.id),
    ]);
    expect(results.sort()).toEqual(['ran', 'skipped']);
    expect(await dispatcher.deliver(first!.id)).toBe('skipped'); // redelivered after it finished
    expect(calls).toBe(1);
    expect((await jobsOf(gen.id)).map((j) => j.type)).toEqual(['analyze_ref', 'analyze_src']);
  });

  it('gives concurrent claimers different jobs (SKIP LOCKED)', async () => {
    const { queue, pipeline } = setup(stubs);
    await newGeneration(pipeline);
    await newGeneration(pipeline);
    const [a, b] = await Promise.all([queue.claimNext(), queue.claimNext()]);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a!.id).not.toBe(b!.id);
  });
});

describe('retries', () => {
  it('fails the generation after a worker throws 3 times', async () => {
    let calls = 0;
    const { pipeline, dispatcher } = setup({
      ...stubs,
      analyze_ref: async () => {
        calls++;
        throw new JobError({ code: 'FFMPEG_CRASHED', message: 'boom', retryable: true });
      },
    });
    const gen = await newGeneration(pipeline);
    await dispatcher.drain();

    expect(calls).toBe(3);
    const [job] = await jobsOf(gen.id);
    expect(job).toMatchObject({ status: 'failed', attempt: 3, lastError: 'FFMPEG_CRASHED: boom' });
    expect(await generation(gen.id)).toMatchObject({
      status: 'failed',
      errorCode: 'FFMPEG_CRASHED',
    });
    await until(() => events.some((e) => e.generationId === gen.id && e.type === 'failed'));
    expect(events.filter((e) => e.generationId === gen.id).at(-1)).toMatchObject({
      type: 'failed',
      code: 'FFMPEG_CRASHED',
    });
  });

  it('recovers when a retry succeeds', async () => {
    let calls = 0;
    const { pipeline, dispatcher } = setup({
      ...stubs,
      plan: async () => {
        if (++calls === 1) throw new Error('transient');
      },
    });
    const gen = await newGeneration(pipeline);
    await dispatcher.drain();
    expect((await generation(gen.id)).status).toBe('completed');
    expect((await jobsOf(gen.id)).find((j) => j.type === 'plan')).toMatchObject({ attempt: 2 });
  });

  it('fails at once on a non-retryable error', async () => {
    let calls = 0;
    const { pipeline, dispatcher } = setup({
      ...stubs,
      analyze_ref: async () => {
        calls++;
        throw new JobError({ code: 'BAD_INPUT', message: 'unusable', retryable: false });
      },
    });
    const gen = await newGeneration(pipeline);
    await dispatcher.drain();
    expect(calls).toBe(1);
    expect(await generation(gen.id)).toMatchObject({ status: 'failed', errorCode: 'BAD_INPUT' });
  });

  it('waits for the backoff before retrying', async () => {
    const queue = new JobQueue(handle.db, { backoffMs: () => 60_000 });
    const pipeline = new Pipeline(handle.db, queue);
    const dispatcher = new Dispatcher(queue, pipeline, {
      ...stubs,
      analyze_ref: () => Promise.reject(new Error('once')),
    });
    const gen = await newGeneration(pipeline);
    const [job] = await jobsOf(gen.id);
    expect(await dispatcher.deliver(job!.id)).toBe('ran');
    expect(await queue.get(job!.id)).toMatchObject({ status: 'queued', attempt: 1 });
    expect(await dispatcher.deliver(job!.id)).toBe('skipped'); // not due for a minute
  });
});

describe('stuck-job sweeper', () => {
  const expireLock = (jobId: string) =>
    handle.db
      .update(jobs)
      .set({ lockedUntil: sql`now() - interval '1 second'` })
      .where(eq(jobs.id, jobId));

  it('re-enqueues a job left running past locked_until', async () => {
    const { queue, pipeline, dispatcher } = setup(stubs);
    const gen = await newGeneration(pipeline);
    const [queued] = await jobsOf(gen.id);
    const started = await queue.start(queued!.id); // a worker took it, then died
    expect(started?.status).toBe('running');
    expect(await queue.sweep()).toMatchObject({ requeued: 0 }); // lock still valid

    await expireLock(started!.id);
    expect(await pipeline.sweep()).toMatchObject({ requeued: 1, failed: 0 });
    expect(await queue.get(started!.id)).toMatchObject({ status: 'queued', attempt: 1 });

    expect(await dispatcher.deliver(started!.id)).toBe('ran');
    expect(await queue.get(started!.id)).toMatchObject({ status: 'succeeded', attempt: 2 });
  });

  it('fails the generation when a stuck job has used all its attempts', async () => {
    const { queue, pipeline } = setup(stubs, 1);
    const gen = await newGeneration(pipeline);
    const [queued] = await jobsOf(gen.id);
    await queue.start(queued!.id);
    await expireLock(queued!.id);
    expect(await pipeline.sweep()).toMatchObject({ failed: 1 });
    expect(await generation(gen.id)).toMatchObject({ status: 'failed', errorCode: 'JOB_TIMEOUT' });
  });

  it('ignores a late success from an attempt that lost its lock', async () => {
    const { queue, pipeline } = setup(stubs);
    const gen = await newGeneration(pipeline);
    const [queued] = await jobsOf(gen.id);
    const first = await queue.start(queued!.id);
    await expireLock(queued!.id);
    await pipeline.sweep();
    const second = await queue.start(queued!.id);
    expect(await pipeline.jobSucceeded(first!)).toBe(false); // stale attempt
    expect(await pipeline.jobSucceeded(second!)).toBe(true);
  });
});
