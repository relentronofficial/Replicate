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
