import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Small test videos generated with ffmpeg's lavfi sources, so no binaries live in git. */
export interface MediaFixtures {
  dir: string;
  /** 2 s, 64x64, 10 fps, with audio. */
  source: string;
  /** 91 s reference (over the 90 s limit). */
  longReference: string;
  /** 181 s source (over the 3 min limit). */
  longSource: string;
  /** 2 s AAC audio, no video. */
  audioOnly: string;
  /** First 60% of an MP4 whose index (moov) is at the end. */
  truncated: string;
}

function ffmpeg(args: string[]): void {
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
}

const tinyVideo = (seconds: number, size: string, fps: number, out: string) =>
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `testsrc=size=${size}:rate=${fps}:duration=${seconds}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    out,
  ]);

export function makeMediaFixtures(): MediaFixtures {
  const dir = mkdtempSync(join(tmpdir(), 'replicut-media-'));
  const f: MediaFixtures = {
    dir,
    source: join(dir, 'source.mp4'),
    longReference: join(dir, 'long-reference.mp4'),
    longSource: join(dir, 'long-source.mp4'),
    audioOnly: join(dir, 'audio.m4a'),
    truncated: join(dir, 'truncated.mp4'),
  };
  tinyVideo(2, '64x64', 10, f.source);
  tinyVideo(91, '32x32', 1, f.longReference);
  tinyVideo(181, '32x32', 1, f.longSource);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', f.audioOnly]);
  const whole = readFileSync(f.source);
  writeFileSync(f.truncated, whole.subarray(0, Math.floor(whole.length * 0.6)));
  return f;
}
