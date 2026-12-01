import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('planner worker', () => {
  it('GET /healthz returns 200', async () => {
    const res = await buildApp().inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', service: 'planner' });
  });
});
