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

export interface OpenRouterVideoOptions {
  apiKey: string;
  origin?: string;
  fetch?: typeof fetch;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Durations each OpenRouter video model accepts, for the models we route to. */
const OPENROUTER_DURATIONS: Record<string, number[]> = {
  'google/veo-3.1-lite': [4, 6, 8],
  'google/veo-3.1-fast': [4, 6, 8],
  'google/veo-3.1': [4, 6, 8],
  'runway/gen-4.5': [2, 3, 4, 5, 6, 7, 8, 9, 10],
  'minimax/hailuo-3-max': [5, 6, 7, 8, 9, 10],
};

/** The nearest duration the model accepts, not below the wanted length when possible. */
export function openRouterSeconds(model: string, seconds: number): number {
  const allowed = OPENROUTER_DURATIONS[model];
  if (!allowed) return Math.min(10, Math.max(4, Math.round(seconds)));
  const sorted = [...allowed].sort((a, b) => a - b);
  return sorted.find((d) => d >= seconds) ?? sorted.at(-1) ?? seconds;
}

/**
 * OpenRouter's video API (Veo, Seedance, Wan, Runway, ...): submit to /api/v1/videos with the
 * still as the first frame, poll `polling_url`, download the first `unsigned_urls` output.
 * Uses the same OPENROUTER_API_KEY as the chat models; cost comes from the job's usage.
 */
export class OpenRouterVideoProvider implements VideoGenProvider {
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly origin: string;

  constructor(private readonly opts: OpenRouterVideoOptions) {
    this.fetch = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.origin = opts.origin ?? 'https://openrouter.ai';
  }

  /** Only OpenRouter's own video URLs get the API key. */
  private get(url: string, signal: AbortSignal): Promise<Response> {
    if (!/^https:\/\/([a-z]+\.)?openrouter\.ai\/api\/v1\/videos\//.test(url)) {
      throw new Error('openrouter video: unexpected url');
    }
    return this.fetch(url, {
      signal,
      redirect: 'error',
      headers: { authorization: `Bearer ${this.opts.apiKey}` },
    });
  }

  async animate(req: AnimateRequest): Promise<AnimateResult> {
    const signal = AbortSignal.timeout(req.timeoutMs);
    const submit = await this.fetch(`${this.origin}/api/v1/videos`, {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        authorization: `Bearer ${this.opts.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: req.model,
        prompt: req.prompt,
        duration: openRouterSeconds(req.model, req.seconds),
        resolution: '720p',
        aspect_ratio: '9:16',
        generate_audio: false,
        frame_images: [
          { type: 'image_url', image_url: { url: req.imageUrl }, frame_type: 'first_frame' },
        ],
      }),
    });
    type Job = {
      polling_url?: string;
      status?: string;
      error?: unknown;
      unsigned_urls?: string[];
      usage?: { cost?: number };
    };
    let job = (await submit.json().catch(() => null)) as Job | null;
    if (!submit.ok || !job?.polling_url) {
      throw new Error(
        `openrouter video ${submit.status}: ${JSON.stringify(job ?? {}).slice(0, 300)}`,
      );
    }
    const pollingUrl = job.polling_url;
    for (;;) {
      if (job.status === 'completed') break;
      if (job.status && ['failed', 'cancelled', 'expired'].includes(job.status)) {
        throw new Error(`openrouter video ${job.status}: ${String(job.error ?? '').slice(0, 200)}`);
      }
      if (signal.aborted) throw new Error('openrouter video: timed out waiting for the clip');
      await this.sleep(this.opts.pollMs ?? 5000);
      const res = await this.get(pollingUrl, signal);
      if (!res.ok) throw new Error(`openrouter video poll ${res.status}`);
      job = (await res.json()) as Job;
    }
    const url = job.unsigned_urls?.[0];
    if (!url) throw new Error('openrouter video: no output url');
    const res = await this.get(url, signal);
    if (!res.ok) throw new Error(`openrouter video download ${res.status}`);
    return {
      mp4: Buffer.from(await res.arrayBuffer()),
      costUsd: typeof job.usage?.cost === 'number' ? job.usage.cost : null,
    };
  }
}

/** One provider and model to try for a clip; routes are tried in order until one works. */
export interface VideoRoute {
  provider: VideoGenProvider;
  model: string;
  /** Seconds the model will make for a wanted length (for budgeting). */
  seconds(wanted: number): number;
  /** Estimated USD for one clip, before it is made. */
  estimateUsd(wanted: number): number;
}

/** USD per second for OpenRouter video models without audio at 720p (December 2026 list). */
const OPENROUTER_PRICE: Record<string, number> = {
  'google/veo-3.1-lite': 0.03,
  'google/veo-3.1-fast': 0.08,
  'bytedance/seedance-2.0-fast': 0.12,
  'alibaba/wan-3.0': 0.1,
  'runway/gen-4.5': 0.12,
  'x-ai/grok-imagine-video': 0.07,
};

export const DEFAULT_OPENROUTER_VIDEO_MODELS = [
  'google/veo-3.1-lite',
  'bytedance/seedance-2.0-fast',
  'alibaba/wan-3.0',
];

export function falRoute(provider: VideoGenProvider, model: string): VideoRoute {
  return {
    provider,
    model,
    seconds: (w) => clipSeconds(model, w),
    estimateUsd: (w) => estimateCostUsd(model, w) ?? 0.15 * clipSeconds(model, w),
  };
}

export function openRouterRoute(provider: VideoGenProvider, model: string): VideoRoute {
  return {
    provider,
    model,
    seconds: (w) => openRouterSeconds(model, w),
    estimateUsd: (w) => (OPENROUTER_PRICE[model] ?? 0.15) * openRouterSeconds(model, w),
  };
}

/**
 * The image-to-video chain from configuration: `fal:<id>` and `openrouter:<id>` entries in
 * order (VIDEO_MODELS), or by default fal's Kling when a fal key is set, then OpenRouter's Veo
 * 3.1 Lite, Seedance 2.0 Fast and Wan 3.0 when an OpenRouter key is set. Empty: stills only.
 */
export function videoRoutes(env: {
  falKey?: string | undefined;
  openRouterKey?: string | undefined;
  models?: string | undefined;
  falModel?: string | undefined;
}): VideoRoute[] {
  const fal = env.falKey ? new FalVideoProvider({ apiKey: env.falKey }) : null;
  const or = env.openRouterKey ? new OpenRouterVideoProvider({ apiKey: env.openRouterKey }) : null;
  const entries = env.models
    ? env.models
        .split(',')
        .map((e) => e.trim())
        .filter(Boolean)
    : [
        `fal:${env.falModel || DEFAULT_VIDEO_MODEL}`,
        ...DEFAULT_OPENROUTER_VIDEO_MODELS.map((m) => `openrouter:${m}`),
      ];
  return entries.flatMap((entry) => {
    const [kind, ...rest] = entry.split(':');
    const model = rest.join(':');
    if (kind === 'fal' && fal && model) return [falRoute(fal, model)];
    if (kind === 'openrouter' && or && model) return [openRouterRoute(or, model)];
    return [];
  });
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
