import { decomposeReference, type AiService } from '@replicut/ai';
import type { ReferenceTimeline } from '@replicut/schemas';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
/** Longest reference the video model watches (PRD: references up to 90 s). */
const MAX_SEC = 90;

/**
 * A small proxy for the video model: 640 px tall, 12 fps, mono audio. A 90 s reference comes out
 * at a few MB, well inside request limits, and keeps all on-screen text readable.
 */
export async function videoProxy(input: string, output: string): Promise<void> {
  await run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-i',
      input,
      '-t',
      String(MAX_SEC),
      '-vf',
      'scale=-2:640,fps=12',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '30',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ac',
      '1',
      '-b:a',
      '48k',
      '-movflags',
      '+faststart',
      output,
    ],
    { maxBuffer: 1 << 24 },
  );
}

export async function durationOf(path: string): Promise<number> {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    path,
  ]);
  return Number(stdout.trim()) || 0;
}

/** Scene cuts (seconds), from FFmpeg's scene-change score. */
export async function sceneCuts(path: string, threshold = 0.3): Promise<number[]> {
  const { stderr } = await run(
    'ffmpeg',
    [
      '-v',
      'info',
      '-i',
      path,
      '-an',
      '-vf',
      `select='gt(scene,${threshold})',showinfo`,
      '-f',
      'null',
      '-',
    ],
    { maxBuffer: 1 << 26 },
  );
  return [...stderr.matchAll(/pts_time:([\d.]+)/g)].map(
    (m) => Math.round(Number(m[1]) * 1000) / 1000,
  );
}

/** Downloads the reference, makes the proxy, measures cuts and asks the video model. */
export async function decompose(ai: AiService, referenceUrl: string): Promise<ReferenceTimeline> {
  const dir = await mkdtemp(join(tmpdir(), 'decompose-'));
  try {
    const res = await fetch(referenceUrl);
    if (!res.ok) throw new Error(`reference download failed: HTTP ${res.status}`);
    const src = join(dir, 'ref');
    await writeFile(src, Buffer.from(await res.arrayBuffer()));
    const proxy = join(dir, 'proxy.mp4');
    await videoProxy(src, proxy);
    const [durationSec, cuts] = await Promise.all([durationOf(proxy), sceneCuts(proxy)]);
    const url = `data:video/mp4;base64,${(await readFile(proxy)).toString('base64')}`;
    return await decomposeReference(ai, url, durationSec, cuts);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
