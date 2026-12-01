import { createDb } from '@replicut/db';
import { sql } from 'drizzle-orm';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
const app = buildApp({
  pingDb: async () => {
    await db.execute(sql`select 1`);
  },
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => pool.end());
  });
}

await app.listen({ host: config.HOST, port: config.PORT });
