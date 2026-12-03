import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { EditPlan } from '@replicut/schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { atempoChain, cropSize, piecewise, segmentFrames } from '../src/render/graph.js';
import { render, type ProbeInfo } from '../src/render/render.js';
import { ffmpeg, pcm, rgbFrames, tmp, toneDb } from './media.js';

const dir = tmp();
const COLOURS = ['red', 'green', 'blue', 'yellow', 'white', 'black'];

const plan = (
  segments: Partial<EditPlan['segments'][number]>[],
  extra: Partial<EditPlan> = {},
): EditPlan => ({
  version: 1,
  output: { w: 1080, h: 1920, fps: 30 },
  segments: segments.map((s) => ({
    src: 'source',
    in: 0,
    out: 1,
    speed: 1,
    crop: { mode: 'center', scale: 1 },
    ...s,
  })),
  ...extra,
});

/** Index of the dominant primary colour of a tiny RGB frame. */
function colourOf(frame: Buffer): string {
  const [r, g, b] = [frame[0]!, frame[1]!, frame[2]!];
  if (r > 200 && g > 200 && b > 200) return 'white';
  if (r > 200 && g > 200) return 'yellow';
  if (r > 200) return 'red';
  if (g > 100) return 'green';
  if (b > 200) return 'blue';
  return 'black';
}

describe('graph helpers', () => {
  it('chains atempo for speeds outside 0.5-2', () => {
    expect(atempoChain(1)).toEqual([]);
    expect(atempoChain(3)).toEqual(['atempo=2', 'atempo=1.5']);
    expect(atempoChain(0.25)).toEqual(['atempo=0.5', 'atempo=0.5']);
  });

  it('sizes the 9:16 crop from the source and zoom', () => {
    expect(cropSize({ width: 1280, height: 720, hasAudio: false }, 1)).toEqual({ w: 404, h: 718 });
    expect(cropSize({ width: 1080, height: 1920, hasAudio: false }, 1.2)).toEqual({
      w: 900,
      h: 1600,
    });
  });

  it('builds a flat piecewise-linear expression', () => {
    expect(
      piecewise([
        { t: 0, v: 10 },
        { t: 1, v: 20 },
      ]),
    ).toBe('lt(t,0)*10+gte(t,0)*lt(t,1)*(10+10*(t-0))+gte(t,1)*20');
  });

  it('counts output frames per segment, with speed', () => {
    expect(segmentFrames(plan([{ in: 1, out: 2, speed: 2 }]).segments[0]!)).toBe(15);
  });
});

describe('render', () => {
  let colours: string;
  let out: string;
  let info: ProbeInfo;

  beforeAll(async () => {
    colours = join(dir, 'colours.mp4');
    const inputs = COLOURS.flatMap((c) => [
      '-f',
      'lavfi',
      '-i',
      `color=c=${c}:s=1280x720:r=30:d=1`,
    ]);
    ffmpeg([
      ...inputs,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=300:duration=6',
      '-filter_complex',
      `${COLOURS.map((_, i) => `[${i}:v]`).join('')}concat=n=${COLOURS.length}:v=1:a=0[v]`,
      '-map',
      '[v]',
      '-map',
      `${COLOURS.length}:a`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      colours,
    ]);
    out = join(dir, 'out.mp4');
    info = await render(
      plan([
        { in: 0.5, out: 1.5 }, // red -> green at output frame 15
        { in: 2.0, out: 2.4 }, // blue from frame 30
        { in: 3.1, out: 3.9 }, // yellow from frame 42
        { in: 4.0, out: 5.0, speed: 2 }, // white from frame 66, 15 frames
      ]),
      [],
      { source: colours, lut: null, music: null, output: out },
    );
  }, 120_000);

  it('cuts every segment boundary within one frame at 30 fps', () => {
    const frames = rgbFrames(out, 4, 4).map(colourOf);
    expect(frames.length).toBeGreaterThanOrEqual(80);
    expect(frames.length).toBeLessThanOrEqual(82);
    const changes = frames.flatMap((c, i) =>
      i > 0 && c !== frames[i - 1] ? [[i, c] as const] : [],
    );
    const expected = [
      [15, 'green'],
      [30, 'blue'],
      [42, 'yellow'],
      [66, 'white'],
    ] as const;
    expect(changes.map(([, c]) => c)).toEqual(expected.map(([, c]) => c));
    changes.forEach(([frame], i) =>
      expect(Math.abs(frame - expected[i]![0])).toBeLessThanOrEqual(1),
    );
  });

  it('matches the output spec (PRD RN-7)', () => {
    const json = execFileSync('ffprobe', [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      out,
    ]).toString();
    const data = JSON.parse(json) as {
      streams: Record<string, string | number>[];
      format: { size: string };
    };
    const v = data.streams.find((s) => s['codec_type'] === 'video')!;
    const a = data.streams.find((s) => s['codec_type'] === 'audio')!;
    expect(v).toMatchObject({
      codec_name: 'h264',
      profile: 'High',
      width: 1080,
      height: 1920,
      pix_fmt: 'yuv420p',
      r_frame_rate: '30/1',
    });
    expect(a).toMatchObject({ codec_name: 'aac', sample_rate: '48000', channels: 2 });
    expect(Number(data.format.size)).toBeLessThanOrEqual(100 * 1024 * 1024);
    expect(info).toMatchObject({ width: 1080, height: 1920 });
  });

  it('joins segments whose effects rescale the frame (shake) without a SAR mismatch', async () => {
    const shaky = join(dir, 'shaky.mp4');
    await render(
      plan([
        { in: 0, out: 1, effects: [{ type: 'shake', at: 0.1, intensity: 0.8 }] },
        { in: 2, out: 3, effects: [{ type: 'punchZoom', at: 0.1, intensity: 0.5 }] },
      ]),
      [],
      { source: colours, lut: null, music: null, output: shaky },
    );
    expect(rgbFrames(shaky, 4, 4).length).toBeGreaterThanOrEqual(59);
  }, 120_000);

  it('crossfades after plain cuts and effects (concat and xfade timebases match)', async () => {
    const mixed = join(dir, 'mixed.mp4');
    await render(
      plan([
        { in: 0, out: 1.4, effects: [{ type: 'punchZoom', at: 0.05, intensity: 0.25 }] },
        {
          in: 1.4,
          out: 2.4,
          crop: { mode: 'center', scale: 1.12 },
          transitionOut: { type: 'whip', dur: 0.25 },
        },
        { in: 2.4, out: 3.8 },
        { in: 3.8, out: 4.8, transitionOut: { type: 'fade', dur: 0.25 } },
        { in: 4.8, out: 6 },
      ]),
      [],
      { source: colours, lut: null, music: null, output: mixed },
    );
    expect(rgbFrames(mixed, 4, 4).length).toBeGreaterThanOrEqual(164);
  }, 120_000);

  it('rejects a segment past the end of the source', async () => {
    await expect(
      render(plan([{ in: 5, out: 9 }]), [], {
        source: colours,
        lut: null,
        music: null,
        output: join(dir, 'x.mp4'),
      }),
    ).rejects.toThrow(/after the source/);
  });
});

describe('face-aware crop', () => {
  it('keeps a moving face inside the centre 60% of the frame for >= 95% of frames', async () => {
    const source = join(dir, 'face.mp4');
    // A white 80x80 "face" moving left to right across a 1280x720 frame over 5 s.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=1280x720:r=30:d=5',
      '-f',
      'lavfi',
      '-i',
      'color=c=white:s=80x80:r=30:d=5',
      '-filter_complex',
      // drawbox evaluates its position once; overlay moves the square over time.
      "[0][1]overlay=x='100+t*200':y=300",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      source,
    ]);
    const track = Array.from({ length: 26 }, (_, i) => {
      const t = i * 0.2;
      return { t, x: (100 + t * 200) / 1280, y: 300 / 720, w: 80 / 1280, h: 80 / 720 };
    });
    const out = join(dir, 'face-out.mp4');
    await render(plan([{ in: 0, out: 5, crop: { mode: 'face', scale: 1 } }]), track, {
      source,
      lut: null,
      music: null,
      output: out,
    });

    const W = 54;
    const frames = rgbFrames(out, W, 96);
    const inside = frames.filter((f) => {
      let sum = 0;
      let n = 0;
      for (let i = 0; i < f.length; i += 3) {
        if (f[i]! > 128) {
          sum += (i / 3) % W;
          n++;
        }
      }
      if (n === 0) return false;
      const cx = sum / n / W;
      return cx >= 0.2 && cx <= 0.8;
    }).length;
    expect(inside / frames.length).toBeGreaterThanOrEqual(0.95);
  }, 120_000);
});

describe('music ducking', () => {
  it('keeps speech at least 10 dB above the music while speech plays', async () => {
    const source = join(dir, 'speech.mp4');
    // "Speech": 300 Hz on 0-2 s and 4-6 s, silence between.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=gray:s=320x568:r=30:d=6',
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='0.5*sin(2*PI*300*t)*(lt(t,2)+gte(t,4))':s=48000:d=6",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      source,
    ]);
    const music = join(dir, 'music.m4a');
    ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=2000:duration=10', '-c:a', 'aac', music]);
    const out = join(dir, 'ducked.mp4');
    await render(
      plan([{ in: 0, out: 6 }], {
        music: { trackId: 'test', gainDb: -3, duck: true, beatAlign: false },
      }),
      [],
      { source, lut: null, music, output: out },
    );
    const audio = pcm(out, 48000);
    for (const [from, to] of [
      [0.5, 1.5],
      [4.5, 5.5],
    ] as const) {
      const speech = toneDb(audio, 48000, 300, from, to);
      const background = toneDb(audio, 48000, 2000, from, to);
      expect(speech - background).toBeGreaterThanOrEqual(10);
    }
    // Between the speech the music comes back up.
    expect(toneDb(audio, 48000, 2000, 2.7, 3.5)).toBeGreaterThan(
      toneDb(audio, 48000, 2000, 0.5, 1.5) + 6,
    );
  }, 120_000);
});

describe('sound effects', () => {
  it('mixes synthesised effects at their output times', async () => {
    const source = join(dir, 'quiet.mp4');
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=gray:s=320x568:r=30:d=8',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo',
      '-t',
      '8',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      source,
    ]);
    const out = join(dir, 'sfx.mp4');
    await render(
      plan([{ in: 0, out: 8 }], {
        sfx: [
          { at: 2, kind: 'ding', gainDb: -3 },
          { at: 5, kind: 'whoosh', gainDb: -3 },
        ],
      }),
      [],
      { source, lut: null, music: null, output: out },
    );
    const audio = pcm(out, 48000);
    const rms = (from: number, to: number) => {
      const part = audio.subarray(Math.round(from * 48000), Math.round(to * 48000));
      return Math.sqrt(part.reduce((s, x) => s + x * x, 0) / part.length);
    };
    expect(rms(2, 2.4)).toBeGreaterThan(0.01); // ding
    expect(rms(5.1, 5.4)).toBeGreaterThan(0.01); // whoosh
    expect(rms(0.5, 1.5)).toBeLessThan(0.002); // silence elsewhere
    expect(rms(3.5, 4.5)).toBeLessThan(0.002);
  }, 120_000);
});
