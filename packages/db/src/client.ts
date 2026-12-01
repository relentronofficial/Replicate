import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type Database = ReturnType<typeof createDb>['db'];

/** Creates a pooled connection. Call `pool.end()` when done. */
export function createDb(connectionString: string, max = 10) {
  const pool = new pg.Pool({ connectionString, max });
  const db = drizzle({ client: pool, schema, casing: 'snake_case' });
  return { db, pool };
}
