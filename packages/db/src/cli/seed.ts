import { createDb } from '../client.js';
import { seed } from '../seed.js';
import { requireDatabaseUrl } from './env.js';

const { db, pool } = createDb(requireDatabaseUrl(), 1);
try {
  await seed(db);
  console.log('seed applied');
} finally {
  await pool.end();
}
