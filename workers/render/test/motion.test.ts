import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderTitles } from '../src/render/motion.js';
import { tmp } from './media.js';

describe('motion graphics (Remotion)', () => {
  it('renders a keyword title as a transparent 1080x1920 clip of the right length', async () => {
    const dir = tmp();
    const [clip] = await renderTitles(
      [{ type: 'title', at: 1, until: 2.5, text: 'LEADS', look: 'glow', color: '#7c4dff' }],
      join(dir, 'titles'),
    );
    const probe = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_streams',
        clip!,
      ]).toString(),
    ) as { streams: { width: number; height: number; pix_fmt: string; nb_frames: string }[] };
    expect(probe.streams[0]).toMatchObject({ width: 1080, height: 1920 });
    expect(probe.streams[0]!.pix_fmt).toMatch(/yuva/);
    expect(Number(probe.streams[0]!.nb_frames)).toBe(45);
  }, 300_000);
});

describe('titles in the Reel', () => {
  it('overlays a title only inside its window', async () => {
    const { render } = await import('../src/render/render.js');
    const { ffmpeg, rgbFrames } = await import('./media.js');
    const dir = tmp();
    const source = join(dir, 'black.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=1080x1920:r=30:d=8',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      source,
    ]);
    const out = join(dir, 'titled.mp4');
    await render(
      {
        version: 1,
        output: { w: 1080, h: 1920, fps: 30 },
        segments: [{ src: 'source', in: 0, out: 8, speed: 1, crop: { mode: 'center', scale: 1 } }],
        overlays: [
          { type: 'title', at: 3, until: 4.5, text: 'LEADS', look: 'box', color: '#ffffff' },
        ],
      },
      [],
      { source, lut: null, music: null, output: out },
    );
    const bright = rgbFrames(out, 27, 48).map((f) => f.reduce((s, v) => s + v, 0) / f.length);
    expect(Math.max(...bright.slice(0, 85))).toBeLessThan(2); // before 2.8 s: black
    expect(bright[115]).toBeGreaterThan(8); // 3.8 s: the white title box
    expect(Math.max(...bright.slice(140))).toBeLessThan(2); // after 4.7 s: gone
  }, 300_000);
});
