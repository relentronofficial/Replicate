import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { EditPlan } from '@replicut/schemas';
import { describe, expect, it } from 'vitest';
import { render } from '../src/render/render.js';
import { ffmpeg, tmp } from './media.js';

/** RMS level (dBFS) of the output's audio between two times. */
function levelDb(file: string, from: number, to: number): number {
  const pcm = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-ss',
    String(from),
    '-t',
    String(to - from),
    '-i',
    file,
    '-ac',
    '1',
    '-ar',
    '16000',
    '-f',
    's16le',
    '-',
  ]);
  const n = pcm.length / 2;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (pcm.readInt16LE(i * 2) / 32768) ** 2;
  return 10 * Math.log10(sum / Math.max(n, 1) + 1e-12);
}

describe('music (engine 7)', () => {
  it('plays the track from its start point, levelled under the voice, and fades out', async () => {
    const dir = tmp();
    const source = join(dir, 'source.mp4');
    const music = join(dir, 'music.m4a');
    // Silent source: only the music is heard.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=gray:s=1080x1920:r=30:d=6',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo',
      '-t',
      '6',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      source,
    ]);
    // A quiet track (-43 dBFS) that starts with 2 s of silence.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='if(gte(t,2),0.01*sin(2*PI*330*t),0)':s=48000:d=12",
      '-c:a',
      'aac',
      music,
    ]);
    const plan: EditPlan = {
      version: 1,
      output: { w: 1080, h: 1920, fps: 30 },
      segments: [{ src: 'source', in: 0, out: 6, speed: 1, crop: { mode: 'center', scale: 1 } }],
      music: { trackId: 't', gainDb: -12, duck: true, beatAlign: false, startSec: 2 },
    };
    const output = join(dir, 'reel.mp4');
    await render(plan, [], { source, lut: null, music, output });
    const early = levelDb(output, 0.8, 1.6);
    // From the start point there is no silence; levelled up from -40 dBFS to about -16 - 12.
    expect(early).toBeGreaterThan(-36);
    expect(early).toBeLessThan(-18);
    // Fading out over the last 1.5 s.
    expect(levelDb(output, 5.7, 5.95)).toBeLessThan(early - 6);
  }, 120_000);
});
