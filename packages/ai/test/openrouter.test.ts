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

  it('falls back to plain JSON mode when a provider rejects the schema, and says why', async () => {
    const formats: unknown[] = [];
    const ok = {
      id: 'gen-2',
      object: 'chat.completion',
      created: 0,
      model: 'google/gemini-pro',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{}' } }],
    };
    const rejecting = (failTimes: number) =>
      (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { response_format: unknown };
        formats.push(body.response_format);
        if (formats.length <= failTimes)
          return new Response(
            JSON.stringify({
              error: {
                code: 400,
                message: 'Provider returned error',
                metadata: { provider_name: 'Google', raw: 'Invalid JSON schema: enum too large' },
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        return new Response(JSON.stringify(ok), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch;
    const request = {
      model: 'google/gemini-pro',
      messages: [{ role: 'user' as const, content: 'hi' }],
      jsonSchema: { name: 'x', schema: { type: 'object' } },
      temperature: 0.2,
      timeoutMs: 1000,
    };

    const res = await new OpenRouterProvider({ apiKey: 'k', fetch: rejecting(1) }).complete(
      request,
    );
    expect(res.content).toBe('{}');
    expect(formats).toEqual([
      expect.objectContaining({ type: 'json_schema' }),
      { type: 'json_object' },
    ]);

    formats.length = 0;
    await expect(
      new OpenRouterProvider({ apiKey: 'k', fetch: rejecting(2) }).complete(request),
    ).rejects.toThrow('Google: Invalid JSON schema: enum too large');
  });
});

describe('music (streamed audio)', () => {
  it('joins the audio deltas across chunk boundaries and reads the cost', async () => {
    const b64 = Buffer.from('RIFFxxxxWAVEdata').toString('base64');
    const events = [
      { choices: [{ delta: { audio: { data: b64.slice(0, 8), format: 'wav' } } }] },
      { choices: [{ delta: { audio: { data: b64.slice(8) } } }] },
      { choices: [{ delta: {} }], usage: { cost: 0.04 } },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(input),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      // Split the stream mid-line to check the reader buffers partial lines.
      const bytes = new TextEncoder().encode(sse);
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes.slice(0, 37));
          c.enqueue(bytes.slice(37));
          c.close();
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    const provider = new OpenRouterProvider({ apiKey: 'k', fetch: fetchImpl });
    const out = await provider.music({
      model: 'google/lyria-3-clip-preview',
      prompt: 'p',
      timeoutMs: 5000,
    });
    expect(out.audio.toString()).toBe('RIFFxxxxWAVEdata');
    expect(out).toMatchObject({ format: 'wav', costUsd: 0.04 });
    expect(seen[0]).toMatchObject({
      url: 'https://openrouter.ai/api/v1/chat/completions',
      body: { model: 'google/lyria-3-clip-preview', modalities: ['text', 'audio'], stream: true },
    });
  });

  it('fails on an error event or an empty stream', async () => {
    const reply = (text: string) =>
      (async () =>
        new Response(text, {
          headers: { 'content-type': 'text/event-stream' },
        })) as unknown as typeof fetch;
    const p1 = new OpenRouterProvider({
      apiKey: 'k',
      fetch: reply('data: {"error":{"message":"busy"}}\n\n'),
    });
    await expect(p1.music({ model: 'm', prompt: 'p', timeoutMs: 5000 })).rejects.toThrow('busy');
    const p2 = new OpenRouterProvider({ apiKey: 'k', fetch: reply('data: [DONE]\n\n') });
    await expect(p2.music({ model: 'm', prompt: 'p', timeoutMs: 5000 })).rejects.toThrow(
      'no audio',
    );
  });
});
