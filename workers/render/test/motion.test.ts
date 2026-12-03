import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compositionFor, renderTitles } from '../src/render/motion.js';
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

describe('technique library', () => {
  it('maps every overlay type to its composition', () => {
    const png = 'data:image/png;base64,AAAA';
    expect(
      [
        {
          type: 'title',
          at: 0,
          until: 2,
          text: 'A',
          look: 'glow',
          color: '#ffffff',
          animation: 'typewriter',
        },
        { type: 'stamp', at: 0, until: 2, text: 'NOTE', color: '#ff0000' },
        { type: 'particles', at: 0, until: 2, color: '#ff8800' },
        { type: 'follow', at: 0, until: 2, handle: 'me' },
        {
          type: 'sticker',
          at: 0,
          until: 2,
          assetId: 'sticker-0',
          position: 'upper',
          size: 0.4,
          animation: 'pop',
        },
      ].map(
        (o, k) =>
          compositionFor(o as Parameters<typeof compositionFor>[0], k, { 'sticker-0': png }).id,
      ),
    ).toEqual(['Title', 'Stamp', 'Particles', 'Follow', 'Sticker']);
    expect(
      compositionFor(
        {
          type: 'title',
          at: 0,
          until: 2,
          text: 'A',
          look: 'glow',
          color: '#ffffff',
          animation: 'flicker',
        },
        0,
      ).props,
    ).toMatchObject({ animation: 'flicker', durationSec: 2 });
    expect(() =>
      compositionFor(
        {
          type: 'sticker',
          at: 0,
          until: 2,
          assetId: 'x',
          position: 'upper',
          size: 0.4,
          animation: 'pop',
        },
        0,
      ),
    ).toThrow(/missing/);
  });

  it('renders the stamp, sparks, follow card and a sticker as transparent clips', async () => {
    const dir = tmp();
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const { createServer } = await import('node:http');
    const server = createServer((_q, r) => r.end(Buffer.from(png.split(',')[1]!, 'base64')));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as { port: number }).port;
    try {
      const clips = await renderTitles(
        [
          { type: 'stamp', at: 0, until: 1, text: 'NOTE', color: '#ff0000' },
          { type: 'particles', at: 0, until: 1, color: '#ff8800' },
          { type: 'follow', at: 0, until: 1, handle: 'me' },
          {
            type: 'sticker',
            at: 0,
            until: 1,
            assetId: 's',
            position: 'upper',
            size: 0.4,
            animation: 'drop',
          },
        ],
        join(dir, 'clips'),
        { s: `http://127.0.0.1:${port}/s.png` },
      );
      expect(clips).toHaveLength(4);
    } finally {
      server.close();
    }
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
