import type { PromptRegistry } from '@replicut/ai';
import { AiError, render, type AiService, type StickerChoice, type VideoRoute } from '@replicut/ai';
import type { AiCallLog } from '@replicut/schemas';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface GeneratedSticker {
  /** Asset id the plan's sticker overlay references. */
  id: string;
  choice: StickerChoice;
  pngBase64: string;
}

/**
 * Keys out the flat green the sticker prompt asks for (chromakey + despill) and scales to at most
 * 768 px: a PNG with alpha the renderer can float over the video.
 */
export async function keyOutGreen(image: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'sticker-'));
  try {
    const input = join(dir, 'in');
    const output = join(dir, 'out.png');
    await writeFile(input, image);
    await run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      input,
      '-vf',
      "chromakey=0x00FF00:0.16:0.05,despill=type=green,scale='min(768,iw)':-2,format=rgba",
      '-frames:v',
      '1',
      output,
    ]);
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Engine 4: draws each chosen sticker with the image models (watermark-free, no text) and keys
 * it out. A sticker that cannot be drawn is skipped; the edit goes on without it.
 */
export async function generateStickers(
  ai: AiService,
  choices: StickerChoice[],
  style: string,
): Promise<GeneratedSticker[]> {
  const out: GeneratedSticker[] = [];
  for (const [k, choice] of choices.entries()) {
    try {
      const dataUrl = await ai.image('asset-sticker', { subject: choice.subject, style }, '1:1');
      const raw = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
      const png = await keyOutGreen(raw);
      out.push({ id: `sticker-${k}`, choice, pngBase64: png.toString('base64') });
    } catch (err) {
      if (err instanceof AiError && err.code === 'AI_BUDGET_EXCEEDED') break;
      if (!(err instanceof AiError)) console.error('sticker failed', String(err).slice(0, 200));
    }
  }
  return out;
}

export interface GeneratedBackground {
  id: string;
  /** Cue where it starts (the model's choice), or the share of the video (fallback). */
  cue?: string;
  share?: number;
  ref?: number | undefined;
  /** What the plate shows (the image prompt's scene), reused to animate it. */
  scene: string;
  pngBase64: string;
}

/** Fits a generated image to a 720x1280 PNG (the renderer scales and moves it to 1080x1920). */
export async function fitVertical(image: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'background-'));
  try {
    const input = join(dir, 'in');
    const output = join(dir, 'out.png');
    await writeFile(input, image);
    await run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      input,
      '-vf',
      'scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,format=rgb24',
      '-frames:v',
      '1',
      output,
    ]);
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Draws full-frame 9:16 plates: backdrops the speaker is cut out onto (engine 3) or B-roll
 * cutaways. A plate that cannot be drawn is skipped; the speaker's own footage stays there.
 */
export async function generatePlates(
  ai: AiService,
  kind: 'background' | 'broll',
  choices: { cue?: string; share?: number; scene: string; ref?: number | undefined }[],
  style: string,
): Promise<GeneratedBackground[]> {
  const out: GeneratedBackground[] = [];
  for (const [k, c] of choices.entries()) {
    try {
      const dataUrl = await ai.image(`asset-${kind}`, { scene: c.scene, style }, '9:16');
      const raw = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
      const png = await fitVertical(raw);
      out.push({
        id: `${kind}-${k}`,
        ...(c.cue !== undefined ? { cue: c.cue } : {}),
        ...(c.share !== undefined ? { share: c.share } : {}),
        ref: c.ref,
        scene: c.scene,
        pngBase64: png.toString('base64'),
      });
    } catch (err) {
      if (err instanceof AiError && err.code === 'AI_BUDGET_EXCEEDED') break;
      if (!(err instanceof AiError)) console.error(`${kind} failed`, String(err).slice(0, 200));
    }
  }
  return out;
}

export interface AnimateOptions {
  /** Most clips per Reel; the rest stay stills with a camera move. */
  maxClips: number;
  budgetUsd: number;
  /** Clip length asked for; B-roll windows are at most 4 s and backgrounds loop. */
  seconds: number;
  timeoutMs: number;
  prompts: PromptRegistry;
}

/** Small JPEG of a plate for the request body (a data URI, so no public URL is needed). */
async function jpegDataUri(png: Buffer): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'animate-'));
  try {
    const input = join(dir, 'in.png');
    const output = join(dir, 'out.jpg');
    await writeFile(input, png);
    await run('ffmpeg', ['-v', 'error', '-y', '-i', input, '-q:v', '3', output]);
    return `data:image/jpeg;base64,${(await readFile(output)).toString('base64')}`;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Engine 4, motion: turns generated plates into short moving clips with an image-to-video model
 * (Kling, Veo, ...), in parallel. Plates come in priority order; those past the clip cap or the
 * budget, and any whose generation fails, stay stills. Returns MP4s by plate id.
 */
export async function animatePlates(
  routes: VideoRoute[],
  plates: (GeneratedBackground & { kind: 'background' | 'broll' })[],
  opts: AnimateOptions,
): Promise<{ clips: Map<string, Buffer>; calls: AiCallLog[] }> {
  const prompt = opts.prompts.get('asset-motion');
  const clips = new Map<string, Buffer>();
  const calls: AiCallLog[] = [];
  const first = routes[0];
  if (!first) return { clips, calls };
  // Budget on the first route's price: fallbacks only run when it fails.
  const chosen: typeof plates = [];
  let planned = 0;
  for (const p of plates) {
    if (chosen.length >= opts.maxClips) break;
    const cost = first.estimateUsd(opts.seconds);
    if (planned + cost > opts.budgetUsd) break;
    planned += cost;
    chosen.push(p);
  }
  await Promise.all(
    chosen.map(async (p) => {
      const vars = {
        scene: p.scene,
        camera: p.kind === 'background' ? 'a very slow push in' : 'a slow dolly or parallax move',
      };
      const imageUrl = await jpegDataUri(Buffer.from(p.pngBase64, 'base64'));
      // Each route in turn (fal Kling, then OpenRouter Veo, Seedance, Wan, ...) until one works.
      for (const route of routes) {
        const started = Date.now();
        const base = {
          role: prompt.role,
          modelId: route.model,
          promptRef: prompt.ref,
          tokensIn: null,
          tokensOut: null,
        };
        try {
          const res = await route.provider.animate({
            model: route.model,
            imageUrl,
            prompt: `${render(prompt.system, vars)}\n\n${render(prompt.user, vars)}`,
            seconds: route.seconds(opts.seconds),
            timeoutMs: opts.timeoutMs,
          });
          clips.set(p.id, await normaliseClip(res.mp4));
          calls.push({
            ...base,
            costUsd: res.costUsd,
            latencyMs: Date.now() - started,
            ok: true,
            error: null,
          });
          return;
        } catch (err) {
          calls.push({
            ...base,
            costUsd: null,
            latencyMs: Date.now() - started,
            ok: false,
            error: String(err).slice(0, 300),
          });
        }
      }
    }),
  );
  return { clips, calls };
}

/**
 * Re-encodes a generated clip to 720x1280, 30 fps, H.264 without audio: checks it is a real
 * video and keeps what travels to storage small and uniform.
 */
export async function normaliseClip(mp4: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'clip-'));
  try {
    const input = join(dir, 'in.mp4');
    const output = join(dir, 'out.mp4');
    await writeFile(input, mp4);
    await run('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      input,
      '-an',
      '-vf',
      'scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=30,format=yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-movflags',
      '+faststart',
      output,
    ]);
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
