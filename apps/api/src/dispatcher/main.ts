import { createDb } from '@replicut/db';
import { Dispatcher, JobQueue, Pipeline, httpJobHandler } from '@replicut/queue';
import { z } from 'zod';
import { FakeGcsStorage } from '../storage/fake-gcs.js';
import { buildDispatcherApp } from './app.js';
import { stageHooks } from './stages.js';

const env = z
  .object({
    DATABASE_URL: z.url(),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().positive().default(4100),
    /** This service as the workers reach it, for progress callbacks. */
    CALLBACK_URL: z.url().default('http://localhost:4100'),
    ANALYZE_URL: z.url().default('http://localhost:8001'),
    PLANNER_URL: z.url().default('http://localhost:8002'),
    RENDER_URL: z.url().default('http://localhost:8003'),
    CONCURRENCY: z.coerce.number().int().positive().default(4),
    STORAGE_URL: z.url().default('http://localhost:4443'),
    ASSETS_BUCKET: z.string().min(3).default('replicut-assets'),
    RENDERS_BUCKET: z.string().min(3).default('replicut-renders'),
  })
  .parse(process.env);

const { db, pool } = createDb(env.DATABASE_URL, env.CONCURRENCY + 2);
const queue = new JobQueue(db);
const pipeline = new Pipeline(db, queue);
// Render upload sessions are used by the render worker inside the stack: internal URLs.
const storage = new FakeGcsStorage({ internalUrl: env.STORAGE_URL, publicUrl: env.STORAGE_URL });
await storage.ensureBucket(env.ASSETS_BUCKET);
await storage.ensureBucket(env.RENDERS_BUCKET);
const app = buildDispatcherApp(queue);

const handler = (workerUrl: string, timeoutMin: number) =>
  httpJobHandler({ workerUrl, callbackUrl: env.CALLBACK_URL, timeoutMs: timeoutMin * 60_000 });

// Worker timeouts follow PRD 5.1.
const dispatcher = new Dispatcher(
  queue,
  pipeline,
  {
    analyze_ref: handler(env.ANALYZE_URL, 30),
    analyze_src: handler(env.ANALYZE_URL, 30),
    plan: handler(env.PLANNER_URL, 20), // includes watching the reference (engine 1)
    render: handler(env.RENDER_URL, 60),
  },
  {
    concurrency: env.CONCURRENCY,
    log: (msg, data) => app.log.info(data ?? {}, msg),
    hooks: stageHooks({
      db,
      storage,
      assetsBucket: env.ASSETS_BUCKET,
      rendersBucket: env.RENDERS_BUCKET,
    }),
  },
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void dispatcher
      .stop()
      .then(() => app.close())
      .then(() => pool.end());
  });
}

await app.listen({ host: env.HOST, port: env.PORT });
await pipeline.sweep(); // pick up jobs stranded by a previous run
dispatcher.start();
