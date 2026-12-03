import { AiError, type AiService, type StickerChoice } from '@replicut/ai';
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
        pngBase64: png.toString('base64'),
      });
    } catch (err) {
      if (err instanceof AiError && err.code === 'AI_BUDGET_EXCEEDED') break;
      if (!(err instanceof AiError)) console.error(`${kind} failed`, String(err).slice(0, 200));
    }
  }
  return out;
}
