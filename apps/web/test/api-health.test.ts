import { describe, expect, it } from 'vitest';
import { getApiHealth } from '../lib/api-health';

const respond = (statusByPath: Record<string, number>): typeof fetch =>
  (async (input: string | URL | Request) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const status = statusByPath[path];
    if (status === undefined) throw new TypeError('fetch failed');
    return new Response('{}', { status });
  }) as typeof fetch;

describe('getApiHealth', () => {
  it('reports ok when both endpoints answer 200', async () => {
    const health = await getApiHealth(
      'http://api:4000',
      respond({ '/healthz': 200, '/readyz': 200 }),
    );
    expect(health).toEqual({ api: 'ok', db: 'ok' });
  });

  it('reports the database unavailable when /readyz answers 503', async () => {
    const health = await getApiHealth(
      'http://api:4000',
      respond({ '/healthz': 200, '/readyz': 503 }),
    );
    expect(health).toEqual({ api: 'ok', db: 'unavailable' });
  });

  it('reports everything unavailable when the api cannot be reached', async () => {
    expect(await getApiHealth('http://api:4000', respond({}))).toEqual({
      api: 'unavailable',
      db: 'unavailable',
    });
  });
});
