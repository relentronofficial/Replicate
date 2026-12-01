import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { StyleDNA } from '@replicut/schemas';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_AI_MODELS,
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  aiModels,
  createDb,
  runMigrations,
  seed,
  styleDnas,
  users,
  workspaces,
} from '../src/index.js';

let container: StartedPostgreSqlContainer;
let handle: ReturnType<typeof createDb>;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  handle = createDb(container.getConnectionUri(), 2);
});

afterAll(async () => {
  await handle?.pool.end();
  await container?.stop();
});

async function tableNames(): Promise<string[]> {
  const result = await handle.db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
  );
  return result.rows.map((r) => r.table_name);
}

async function countRows(): Promise<Record<string, number>> {
  const [u, w, m] = await Promise.all([
    handle.db.$count(users),
    handle.db.$count(workspaces),
    handle.db.$count(aiModels),
  ]);
  return { users: u, workspaces: w, aiModels: m };
}

const unknownStyle: StyleDNA = {
  version: 1,
  visual: 'unknown',
  composition: 'unknown',
  editing: 'unknown',
  captions: 'unknown',
  effects: 'unknown',
  transitions: 'unknown',
  music: 'unknown',
  structure: 'unknown',
};

describe('migrations', () => {
  it('apply to an empty Postgres 16 and create the MVP tables', async () => {
    await runMigrations(handle.db);
    expect(await tableNames()).toEqual([
      'ai_calls',
      'ai_models',
      'assets',
      'content_dnas',
      'generations',
      'job_events',
      'jobs',
      'music_tracks',
      'projects',
      'references',
      'style_dnas',
      'users',
      'workspaces',
    ]);
  });

  it('are a no-op when applied a second time', async () => {
    const before = await handle.db.execute(
      sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
    );
    await runMigrations(handle.db);
    const after = await handle.db.execute(
      sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
    );
    expect(after.rows).toEqual(before.rows);
    expect(await tableNames()).toHaveLength(13);
  });
});

describe('seed', () => {
  it('creates the local user, workspace and model router rows', async () => {
    await seed(handle.db);
    expect(await countRows()).toEqual({
      users: 1,
      workspaces: 1,
      aiModels: DEFAULT_AI_MODELS.length,
    });
    const [ws] = await handle.db.select().from(workspaces);
    expect(ws).toMatchObject({ id: LOCAL_WORKSPACE_ID, ownerId: LOCAL_USER_ID });
  });

  it('is idempotent', async () => {
    const before = await countRows();
    await seed(handle.db);
    expect(await countRows()).toEqual(before);
  });
});

describe('constraints', () => {
  it('style_dnas enforces UNIQUE(workspace_id, fingerprint)', async () => {
    const row = {
      workspaceId: LOCAL_WORKSPACE_ID,
      fingerprint: 'a'.repeat(64),
      schemaVersion: 1,
      data: unknownStyle,
    };
    await handle.db.insert(styleDnas).values(row);
    await expect(handle.db.insert(styleDnas).values(row)).rejects.toThrow();
  });

  it('round-trips typed jsonb and generates UUIDv7 ids', async () => {
    const [inserted] = await handle.db
      .insert(styleDnas)
      .values({
        workspaceId: LOCAL_WORKSPACE_ID,
        fingerprint: 'b'.repeat(64),
        schemaVersion: 1,
        data: unknownStyle,
      })
      .returning();
    expect(inserted?.data).toEqual(unknownStyle);
    // Version nibble of a UUIDv7 is 7.
    expect(inserted?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
  });

  it('treats user emails case-insensitively', async () => {
    await expect(handle.db.insert(users).values({ email: 'LOCAL@replicut.dev' })).rejects.toThrow();
  });
});
