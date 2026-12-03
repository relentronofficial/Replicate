import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type Database = ReturnType<typeof createDb>['db'];

/** Called when an idle pooled connection fails (e.g. Postgres restarted). */
export type PoolErrorHandler = (err: Error) => void;

const logPoolError: PoolErrorHandler = (err) => {
  // Message only: connection errors can carry the connection string.
  console.warn(`postgres pool: idle connection error: ${err.message}`);
};

/**
 * Creates a pooled connection. Call `pool.end()` when done.
 *
 * The pool emits `error` when the server drops an idle connection; an unhandled `error` event
 * would crash the process, so one is always attached. The broken client is discarded and the next
 * query opens a fresh connection.
 */
export function createDb(connectionString: string, max = 10, onError = logPoolError) {
  const pool = new pg.Pool({ connectionString, max });
  pool.on('error', onError);
  const db = drizzle({ client: pool, schema, casing: 'snake_case' });
  return { db, pool };
}
