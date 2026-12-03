import { join } from 'node:path';
import type { EditPlan } from '@replicut/schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { ENCODE_ARGS, buildGraph } from '../src/render/graph.js';
import { render } from '../src/render/render.js';
import { ffmpeg, rgbFrames, tmp } from './media.js';

/**
 * Engine 3: the speaker (white in the matte) stays; everything else shows the backdrop, only
 * inside the background window, through cuts and crossfades.
 */
describe('background replacement', () => {
  const dir = tmp();
  let frames: Buffer[];

  beforeAll(async () => {
    const source = join(dir, 'source.mp4');
    const matte = join(dir, 'matte.mp4');
    const backdrop = join(dir, 'backdrop.png');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00c000:s=1080x1920:r=30:d=4',
      '-pix_fmt',
      'yuv420p',
      source,
    ]);
    // Left half is the "speaker", as the analyzer writes it: grey H.264 at 15 fps, 360x640.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=360x640:r=15:d=4,drawbox=x=0:y=0:w=180:h=640:color=white:t=fill',
      '-pix_fmt',
      'yuv420p',
      matte,
    ]);
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x0000e0:s=720x1280', '-frames:v', '1', backdrop]);
    const plan: EditPlan = {
      version: 1,
      output: { w: 1080, h: 1920, fps: 30 },
      segments: [
        {
          src: 'source',
          in: 0,
          out: 2,
          speed: 1,
          crop: { mode: 'center', scale: 1 },
          transitionOut: { type: 'fade', dur: 0.2 },
        },
        {
          src: 'source',
          in: 2,
          out: 4,
          speed: 1,
          crop: { mode: 'center', scale: 1 },
          effects: [{ type: 'punchZoom', at: 0.2, intensity: 0.5 }],
        },
      ],
      backgrounds: [{ at: 1, until: 3, assetId: 'background-0', motion: 'push' }],
    };
    const output = join(dir, 'reel.mp4');
    await render(plan, [], {
      source,
      lut: null,
      music: null,
      output,
      matte,
      backdrops: { 'background-0': backdrop },
    });
    frames = rgbFrames(output, 8, 8);
  }, 120_000);

  /** [r, g, b] of the pixel at column x, middle row, of an 8x8 frame. */
  const px = (frame: Buffer, x: number) => {
    const i = (4 * 8 + x) * 3;
    return [frame[i]!, frame[i + 1]!, frame[i + 2]!];
  };
  const isGreen = ([r, g, b]: number[]) => g! > 150 && r! < 80 && b! < 80;
  const isBlue = ([r, g, b]: number[]) => b! > 150 && r! < 80 && g! < 80;

  it('keeps the original frame outside the window', () => {
    for (const t of [0.5, 3.6]) {
      const f = frames[Math.round(t * 30)]!;
      expect(isGreen(px(f, 0))).toBe(true);
      expect(isGreen(px(f, 7))).toBe(true);
    }
  });

  it('puts the backdrop behind the speaker inside the window, across the cut and zoom', () => {
    for (const t of [1.5, 2.5]) {
      const f = frames[Math.round(t * 30)]!;
      expect(isGreen(px(f, 0))).toBe(true); // the speaker
      expect(isBlue(px(f, 7))).toBe(true); // the backdrop
    }
  });
});

describe('B-roll cutaway', () => {
  it('covers the whole frame inside its window only', async () => {
    const dir = tmp();
    const source = join(dir, 'source.mp4');
    const image = join(dir, 'broll.png');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00c000:s=1080x1920:r=30:d=3',
      '-pix_fmt',
      'yuv420p',
      source,
    ]);
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x0000e0:s=720x1280', '-frames:v', '1', image]);
    const output = join(dir, 'reel.mp4');
    await render(
      {
        version: 1,
        output: { w: 1080, h: 1920, fps: 30 },
        segments: [{ src: 'source', in: 0, out: 3, speed: 1, crop: { mode: 'center', scale: 1 } }],
        broll: [{ at: 1, until: 2, assetId: 'broll-0', motion: 'drift' }],
      },
      [],
      { source, lut: null, music: null, output, backdrops: { 'broll-0': image } },
    );
    const frames = rgbFrames(output, 4, 4);
    const blue = (f: Buffer) => f[2]! > 150 && f[1]! < 80;
    expect(blue(frames[15]!)).toBe(false);
    expect(blue(frames[45]!)).toBe(true);
    expect(blue(frames[75]!)).toBe(false);
  }, 120_000);
});

describe('animated B-roll', () => {
  it('plays the moving clip in the window, looping it, instead of the still', async () => {
    const dir = tmp();
    const source = join(dir, 'source.mp4');
    const image = join(dir, 'broll.png');
    const clip = join(dir, 'broll.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00c000:s=1080x1920:r=30:d=3',
      '-pix_fmt',
      'yuv420p',
      source,
    ]);
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x0000e0:s=720x1280', '-frames:v', '1', image]);
    // 1 s clip: red for half a second, then yellow.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      "color=c=red:s=720x1280:r=30:d=1,drawbox=x=0:y=0:w=iw:h=ih:color=yellow:t=fill:enable='gte(t,0.5)'",
      '-pix_fmt',
      'yuv420p',
      clip,
    ]);
    const output = join(dir, 'reel.mp4');
    await render(
      {
        version: 1,
        output: { w: 1080, h: 1920, fps: 30 },
        segments: [{ src: 'source', in: 0, out: 3, speed: 1, crop: { mode: 'center', scale: 1 } }],
        broll: [{ at: 1, until: 2.6, assetId: 'broll-0', motion: 'push', animated: true }],
      },
      [],
      {
        source,
        lut: null,
        music: null,
        output,
        backdrops: { 'broll-0': image },
        clips: { 'broll-0': clip },
      },
    );
    const frames = rgbFrames(output, 4, 4);
    const red = (f: Buffer) => f[0]! > 150 && f[1]! < 80;
    const yellow = (f: Buffer) => f[0]! > 150 && f[1]! > 150 && f[2]! < 100;
    const green = (f: Buffer) => f[1]! > 120 && f[0]! < 80;
    expect(green(frames[15]!)).toBe(true);
    expect(red(frames[37]!)).toBe(true); // 0.25 s into the clip
    expect(yellow(frames[52]!)).toBe(true); // 0.75 s
    expect(red(frames[67]!)).toBe(true); // looped: 0.25 s again
    expect(green(frames[85]!)).toBe(true);
  }, 120_000);
});

describe('title behind the speaker', () => {
  it('draws the title over the background but under the cut-out speaker', () => {
    const dir = tmp();
    const source = join(dir, 'source.mp4');
    const matte = join(dir, 'matte.mp4');
    const title = join(dir, 'title.mov');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00c000:s=1080x1920:r=30:d=2',
      '-pix_fmt',
      'yuv420p',
      source,
    ]);
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=360x640:r=15:d=2,drawbox=x=0:y=0:w=180:h=640:color=white:t=fill',
      '-pix_fmt',
      'yuv420p',
      matte,
    ]);
    // A full-frame opaque red "title" clip with alpha, as Remotion writes them.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=0xe00000:s=1080x1920:r=30:d=1,format=yuva444p10le',
      '-c:v',
      'prores_ks',
      '-profile:v',
      '4444',
      title,
    ]);
    const plan: EditPlan = {
      version: 1,
      output: { w: 1080, h: 1920, fps: 30 },
      segments: [{ src: 'source', in: 0, out: 2, speed: 1, crop: { mode: 'center', scale: 1 } }],
    };
    const { graph, video, audio } = buildGraph({
      plan,
      source: { width: 1080, height: 1920, hasAudio: false },
      faceTrack: [],
      musicInput: null,
      lutPath: null,
      assPath: null,
      fontsDir: dir,
      titles: [{ input: 1, at: 0.5, until: 1.5, behind: true }],
      matteInput: 2,
    });
    const output = join(dir, 'reel.mp4');
    ffmpeg([
      '-i',
      source,
      '-i',
      title,
      '-i',
      matte,
      '-filter_complex',
      graph,
      '-map',
      `[${video}]`,
      '-map',
      `[${audio}]`,
      ...ENCODE_ARGS,
      output,
    ]);
    const frames = rgbFrames(output, 8, 8);
    const px = (f: Buffer, x: number) => [f[(4 * 8 + x) * 3]!, f[(4 * 8 + x) * 3 + 1]!];
    const red = ([r, g]: number[]) => r! > 150 && g! < 80;
    const green = ([r, g]: number[]) => g! > 150 && r! < 80;
    const mid = frames[30]!;
    expect(green(px(mid, 0))).toBe(true); // the speaker covers the title
    expect(red(px(mid, 7))).toBe(true); // the title shows around the speaker
    expect(green(px(frames[5]!, 7))).toBe(true); // nothing before its window
  }, 120_000);
});
