import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/index.js';

let container: StartedPostgreSqlContainer;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
});

afterAll(async () => {
  await container?.stop();
});

describe('createDb pool', () => {
  it('survives the server dropping idle connections, and reconnects', async () => {
    const errors: Error[] = [];
    const { db, pool } = createDb(container.getConnectionUri(), 2, (err) => errors.push(err));
    await db.execute(sql`select 1`); // leaves one idle client in the pool

    // Kill every other backend, as a Postgres restart would.
    const admin = new pg.Client({ connectionString: container.getConnectionUri() });
    await admin.connect();
    await admin.query(
      'select pg_terminate_backend(pid) from pg_stat_activity where pid <> pg_backend_pid() and datname = current_database()',
    );
    await admin.end();
    await expect.poll(() => errors.length).toBeGreaterThan(0);

    // Without an 'error' listener the process would have crashed; the pool must still work.
    await expect(db.execute(sql`select 1 as ok`)).resolves.toMatchObject({ rows: [{ ok: 1 }] });
    await pool.end();
  });
});
