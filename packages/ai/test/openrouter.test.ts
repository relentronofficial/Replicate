import { describe, expect, it } from 'vitest';
import { OpenRouterProvider } from '../src/index.js';

describe('OpenRouterProvider', () => {
  it('sends attribution headers, JSON schema and data-collection deny; reads usage cost', async () => {
    let seen: { url: string; headers: Headers; body: Record<string, unknown> } | undefined;
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen = {
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      };
      return new Response(
        JSON.stringify({
          id: 'gen-1',
          object: 'chat.completion',
          created: 0,
          model: 'google/gemini-flash',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: '{"ok":true}' },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 8, total_tokens: 128, cost: 0.00042 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const provider = new OpenRouterProvider({ apiKey: 'test-key', fetch: fakeFetch });
    const res = await provider.complete({
      model: 'google/gemini-flash',
      messages: [{ role: 'user', content: 'hi' }],
      jsonSchema: { name: 'x', schema: { type: 'object' } },
      temperature: 0.2,
      timeoutMs: 1000,
    });

    expect(seen?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(seen?.headers.get('http-referer')).toBe('https://replicut.ai');
    expect(seen?.headers.get('x-title')).toBe('Replicut');
    expect(seen?.headers.get('authorization')).toBe('Bearer test-key');
    expect(seen?.body).toMatchObject({
      model: 'google/gemini-flash',
      response_format: { type: 'json_schema', json_schema: { name: 'x' } },
      usage: { include: true },
      provider: { data_collection: 'deny' },
    });
    expect(res).toEqual({ content: '{"ok":true}', tokensIn: 120, tokensOut: 8, costUsd: 0.00042 });
  });
});
