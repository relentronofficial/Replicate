import { createDb } from '../client.js';
import { runMigrations } from '../migrate.js';
import { requireDatabaseUrl } from './env.js';

const { db, pool } = createDb(requireDatabaseUrl(), 1);
try {
  await runMigrations(db);
  console.log('migrations applied');
} finally {
  await pool.end();
}
