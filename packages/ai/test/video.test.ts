import { describe, expect, it } from 'vitest';
import {
  FalVideoProvider,
  OpenRouterVideoProvider,
  clipSeconds,
  estimateCostUsd,
  falInput,
  videoRoutes,
} from '../src/video.js';

const req = {
  model: 'kling/v4/flash/image-to-video',
  imageUrl: 'data:image/jpeg;base64,AAAA',
  prompt: 'steam rises',
  seconds: 5,
  timeoutMs: 10_000,
};

/** A fake fal queue: answers by URL and records every request. */
function fakeFal(
  statuses: object[],
  result: object = { video: { url: 'https://cdn.example/v.mp4' } },
) {
  const seen: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    seen.push({
      url,
      method: init?.method ?? 'GET',
      auth: headers.get('authorization'),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    if (url.endsWith('/status')) return Response.json(statuses.shift());
    if (url.endsWith('/r1')) return Response.json(result);
    if (url === 'https://queue.fal.run/kling/v4/flash/image-to-video') {
      return Response.json({
        status: 'IN_QUEUE',
        request_id: 'r1',
        status_url: 'https://queue.fal.run/kling/requests/r1/status',
        response_url: 'https://queue.fal.run/kling/requests/r1',
      });
    }

    if (url === 'https://cdn.example/v.mp4') return new Response(new Uint8Array([1, 2, 3]));
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { seen, fetchImpl };
}

describe('fal image-to-video', () => {
  it('submits, polls until COMPLETED and downloads the clip', async () => {
    const { seen, fetchImpl } = fakeFal([
      { status: 'IN_QUEUE' },
      { status: 'IN_PROGRESS' },
      { status: 'COMPLETED' },
    ]);
    const fal = new FalVideoProvider({ apiKey: 'k', fetch: fetchImpl, sleep: async () => {} });
    const out = await fal.animate(req);
    expect([...out.mp4]).toEqual([1, 2, 3]);
    expect(out.costUsd).toBe(0.47);
    expect(seen[0]).toMatchObject({
      url: 'https://queue.fal.run/kling/v4/flash/image-to-video',
      method: 'POST',
      auth: 'Key k',
      body: { prompt: 'steam rises', start_image_url: req.imageUrl, duration: 5 },
    });
    expect(seen.filter((s) => s.url.endsWith('/status'))).toHaveLength(3);
  });

  it('fails when the request completed with an error', async () => {
    const { fetchImpl } = fakeFal([{ status: 'COMPLETED', error: 'nsfw', error_type: 'policy' }]);
    const fal = new FalVideoProvider({ apiKey: 'k', fetch: fetchImpl, sleep: async () => {} });
    await expect(fal.animate(req)).rejects.toThrow('fal: policy');
  });

  it('refuses a result without an https video url', async () => {
    const { fetchImpl } = fakeFal([{ status: 'COMPLETED' }], { video: { url: 'file:///etc/x' } });
    const fal = new FalVideoProvider({ apiKey: 'k', fetch: fetchImpl, sleep: async () => {} });
    await expect(fal.animate(req)).rejects.toThrow('no video url');
  });

  it('shapes the input per model family', () => {
    const veo = falInput({ ...req, model: 'fal-ai/veo3.1/fast/image-to-video', seconds: 5 });
    expect(veo).toMatchObject({
      image_url: req.imageUrl,
      aspect_ratio: '9:16',
      duration: '6s',
      generate_audio: false,
    });
    const kling3 = falInput({ ...req, model: 'fal-ai/kling-video/v3/standard/image-to-video' });
    expect(kling3).toMatchObject({ image_url: req.imageUrl, duration: '5', aspect_ratio: '9:16' });
    expect(clipSeconds('kling/v4/image-to-video', 1)).toBe(3);
    expect(estimateCostUsd('unknown/model', 5)).toBeNull();
  });
});

describe('OpenRouter image-to-video', () => {
  function fakeOpenRouter(states: object[]) {
    const seen: { url: string; auth: string | null; body: unknown }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.push({
        url,
        auth: new Headers(init?.headers).get('authorization'),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url === 'https://openrouter.ai/api/v1/videos') {
        return Response.json({
          id: 'job1',
          status: 'pending',
          polling_url: 'https://openrouter.ai/api/v1/videos/job1',
        });
      }
      if (url === 'https://openrouter.ai/api/v1/videos/job1') return Response.json(states.shift());
      if (url === 'https://openrouter.ai/api/v1/videos/job1/content?index=0') {
        return new Response(new Uint8Array([7, 8]));
      }
      return new Response('nope', { status: 404 });
    }) as typeof fetch;
    return { seen, fetchImpl };
  }
  const veo = { ...req, model: 'google/veo-3.1-lite' };

  it('sends the still as the first frame in 9:16, polls and downloads with the key', async () => {
    const { seen, fetchImpl } = fakeOpenRouter([
      { status: 'in_progress' },
      {
        status: 'completed',
        unsigned_urls: ['https://openrouter.ai/api/v1/videos/job1/content?index=0'],
        usage: { cost: 0.18 },
      },
    ]);
    const or = new OpenRouterVideoProvider({
      apiKey: 'k',
      fetch: fetchImpl,
      sleep: async () => {},
    });
    const out = await or.animate(veo);
    expect([...out.mp4]).toEqual([7, 8]);
    expect(out.costUsd).toBe(0.18);
    expect(seen[0]?.body).toMatchObject({
      model: 'google/veo-3.1-lite',
      duration: 6,
      aspect_ratio: '9:16',
      generate_audio: false,
      frame_images: [
        { type: 'image_url', image_url: { url: req.imageUrl }, frame_type: 'first_frame' },
      ],
    });
    expect(seen.every((s) => s.auth === 'Bearer k')).toBe(true);
  });

  it('fails on a failed job', async () => {
    const { fetchImpl } = fakeOpenRouter([{ status: 'failed', error: 'moderation' }]);
    const or = new OpenRouterVideoProvider({
      apiKey: 'k',
      fetch: fetchImpl,
      sleep: async () => {},
    });
    await expect(or.animate(veo)).rejects.toThrow('openrouter video failed: moderation');
  });

  it('never sends the key to a download url off OpenRouter', async () => {
    const { fetchImpl } = fakeOpenRouter([
      { status: 'completed', unsigned_urls: ['https://evil.example/v.mp4'] },
    ]);
    const or = new OpenRouterVideoProvider({
      apiKey: 'k',
      fetch: fetchImpl,
      sleep: async () => {},
    });
    await expect(or.animate(veo)).rejects.toThrow('unexpected url');
  });
});

describe('video routes', () => {
  it('puts fal Kling first, then OpenRouter models, keeping only providers with a key', () => {
    expect(videoRoutes({ falKey: 'f', openRouterKey: 'o' }).map((r) => r.model)).toEqual([
      'kling/v4/flash/image-to-video',
      'google/veo-3.1-lite',
      'bytedance/seedance-2.0-fast',
      'alibaba/wan-3.0',
    ]);
    expect(videoRoutes({ openRouterKey: 'o' }).map((r) => r.model)[0]).toBe('google/veo-3.1-lite');
    expect(videoRoutes({})).toEqual([]);
    expect(
      videoRoutes({ openRouterKey: 'o', models: 'openrouter:runway/gen-4.5, fal:x' }).map(
        (r) => r.model,
      ),
    ).toEqual(['runway/gen-4.5']);
  });
});
