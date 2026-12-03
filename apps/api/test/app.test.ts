import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb } from '@replicut/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('health endpoints', () => {
  it('GET /healthz returns 200 without touching the database', async () => {
    const app = buildApp({ pingDb: () => Promise.reject(new Error('should not be called')) });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', service: 'api' });
  });

  it('GET /readyz returns 503 when the database is unreachable', async () => {
    const app = buildApp({ pingDb: () => Promise.reject(new Error('connection refused')) });
    const res = await app.inject({ method: 'GET', url: '/readyz' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'unavailable', db: 'unreachable' });
  });

  describe('with a real Postgres 16', () => {
    let container: StartedPostgreSqlContainer;
    let handle: ReturnType<typeof createDb>;

    beforeAll(async () => {
      container = await new PostgreSqlContainer('postgres:16-alpine').start();
      handle = createDb(container.getConnectionUri(), 1);
    });

    afterAll(async () => {
      await handle?.pool.end();
      await container?.stop();
    });

    it('GET /readyz returns 200 when the database answers', async () => {
      const app = buildApp({
        pingDb: async () => {
          await handle.db.execute(sql`select 1`);
        },
      });
      const res = await app.inject({ method: 'GET', url: '/readyz' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok', db: 'ok' });
    });
  });
});

describe('config', () => {
  it('applies defaults and coerces the port', () => {
    expect(loadConfig({ DATABASE_URL: 'postgres://u:p@db:5432/x', PORT: '4100' })).toEqual({
      DATABASE_URL: 'postgres://u:p@db:5432/x',
      PORT: 4100,
      HOST: '0.0.0.0',
      STORAGE_URL: 'http://localhost:4443',
      STORAGE_PUBLIC_URL: 'http://localhost:4443',
      UPLOADS_BUCKET: 'replicut-uploads',
    });
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow();
  });
});
