/**
 * Image-to-video generation (engine 4, motion): turns a generated still into a short moving clip.
 * Behind `VideoGenProvider` so the hosted service can change; fal.ai's queue API is the default.
 */

export interface AnimateRequest {
  /** Model id on the provider, e.g. `kling/v4/flash/image-to-video`. */
  model: string;
  /** The first frame, as a URL or a `data:` URI. */
  imageUrl: string;
  /** What moves and how the camera moves. */
  prompt: string;
  /** Wanted clip length in seconds (the model rounds to what it supports). */
  seconds: number;
  timeoutMs: number;
}

export interface AnimateResult {
  mp4: Buffer;
  /** Estimated from the model's per-second price; null when the model is not in the table. */
  costUsd: number | null;
}

export interface VideoGenProvider {
  animate(req: AnimateRequest): Promise<AnimateResult>;
}

/** USD per generated second at 720p (fal.ai price list, December 2026). */
const PRICE_PER_SECOND: Record<string, number> = {
  'kling/v4/flash/image-to-video': 0.094,
  'kling/v4/image-to-video': 0.157,
  'fal-ai/kling-video/v3/standard/image-to-video': 0.084,
  'fal-ai/kling-video/v3/pro/image-to-video': 0.112,
  'fal-ai/veo3.1/fast/image-to-video': 0.1,
  'fal-ai/veo3.1/lite/image-to-video': 0.05,
};

export const DEFAULT_VIDEO_MODEL = 'kling/v4/flash/image-to-video';

/** Seconds the model will actually make for a wanted length. */
export function clipSeconds(model: string, seconds: number): number {
  if (model.includes('veo')) return seconds <= 4 ? 4 : seconds <= 6 ? 6 : 8;
  return Math.min(10, Math.max(3, Math.round(seconds)));
}

export function estimateCostUsd(model: string, seconds: number): number | null {
  const price = PRICE_PER_SECOND[model];
  return price === undefined ? null : Math.round(price * clipSeconds(model, seconds) * 1e4) / 1e4;
}

/** Request body for a model family: the image field and duration format differ between them. */
export function falInput(req: AnimateRequest): Record<string, unknown> {
  const seconds = clipSeconds(req.model, req.seconds);
  if (req.model.includes('veo')) {
    return {
      prompt: req.prompt,
      image_url: req.imageUrl,
      aspect_ratio: '9:16',
      duration: `${seconds}s`,
      resolution: '720p',
      generate_audio: false,
    };
  }
  if (req.model.startsWith('kling/v4')) {
    return { prompt: req.prompt, start_image_url: req.imageUrl, duration: seconds };
  }
  // Kling 3 and most other image-to-video endpoints.
  return {
    prompt: req.prompt,
    image_url: req.imageUrl,
    duration: String(seconds),
    aspect_ratio: '9:16',
  };
}

interface QueueStatus {
  status?: string;
  error?: unknown;
  error_type?: unknown;
}

export interface FalOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Wait between status polls. */
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** fal.ai queue API: submit, poll the status URL until COMPLETED, read the result, download. */
export class FalVideoProvider implements VideoGenProvider {
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: FalOptions) {
    this.fetch = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async json(url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
    const res = await this.fetch(url, {
      ...init,
      signal,
      headers: {
        authorization: `Key ${this.opts.apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const detail = JSON.stringify(body ?? {}).slice(0, 300);
      throw new Error(`fal ${res.status}: ${detail}`);
    }
    return body;
  }

  async animate(req: AnimateRequest): Promise<AnimateResult> {
    const signal = AbortSignal.timeout(req.timeoutMs);
    const base = this.opts.baseUrl ?? 'https://queue.fal.run';
    const submitted = (await this.json(
      `${base}/${req.model}`,
      { method: 'POST', body: JSON.stringify(falInput(req)) },
      signal,
    )) as { status_url?: string; response_url?: string };
    if (!submitted.status_url || !submitted.response_url) {
      throw new Error('fal: submit reply has no status_url');
    }
    for (;;) {
      if (signal.aborted) throw new Error('fal: timed out waiting for the clip');
      const s = (await this.json(submitted.status_url, { method: 'GET' }, signal)) as QueueStatus;
      if (s.status === 'COMPLETED') {
        if (s.error) throw new Error(`fal: ${String(s.error_type ?? 'error')}`);
        break;
      }
      if (s.status !== 'IN_QUEUE' && s.status !== 'IN_PROGRESS') {
        throw new Error(`fal: unexpected status ${String(s.status)}`);
      }
      await this.sleep(this.opts.pollMs ?? 4000);
    }
    const result = (await this.json(submitted.response_url, { method: 'GET' }, signal)) as {
      video?: { url?: string };
    };
    const url = result.video?.url;
    if (!url || !/^https:\/\//.test(url)) throw new Error('fal: result has no video url');
    const res = await this.fetch(url, { signal });
    if (!res.ok) throw new Error(`fal: video download ${res.status}`);
    return {
      mp4: Buffer.from(await res.arrayBuffer()),
      costUsd: estimateCostUsd(req.model, req.seconds),
    };
  }
}

/** Offline stand-in for tests: returns a fixed clip and records the requests. */
export class FixtureVideoProvider implements VideoGenProvider {
  readonly requests: AnimateRequest[] = [];
  constructor(private readonly reply: (req: AnimateRequest) => Promise<Buffer>) {}

  async animate(req: AnimateRequest): Promise<AnimateResult> {
    this.requests.push(req);
    return { mp4: await this.reply(req), costUsd: estimateCostUsd(req.model, req.seconds) };
  }
}
