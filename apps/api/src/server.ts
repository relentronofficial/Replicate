import { setTimeout as sleep } from 'node:timers/promises';
import { createDb } from '@replicut/db';
import { JobQueue, Pipeline } from '@replicut/queue';
import { sql } from 'drizzle-orm';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { ProgressHub } from './progress/hub.js';
import { FakeGcsStorage } from './storage/fake-gcs.js';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const storage = new FakeGcsStorage({
  internalUrl: config.STORAGE_URL,
  publicUrl: config.STORAGE_PUBLIC_URL,
});

// Storage may still be starting; retry for up to ~30 s before giving up.
for (let attempt = 1; ; attempt++) {
  try {
    await storage.ensureBucket(config.UPLOADS_BUCKET);
    break;
  } catch (err) {
    if (attempt >= 30) throw err;
    await sleep(1000);
  }
}

const hub = new ProgressHub(config.DATABASE_URL, (msg) => console.warn(msg));
await hub.start();
const pipeline = new Pipeline(db, new JobQueue(db));

const app = buildApp({
  pingDb: async () => {
    await db.execute(sql`select 1`);
  },
  uploads: { db, storage, uploadsBucket: config.UPLOADS_BUCKET },
  generations: { db, pipeline, hub, storage },
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app
      .close()
      .then(() => hub.stop())
      .then(() => pool.end());
  });
}

await app.listen({ host: config.HOST, port: config.PORT });
