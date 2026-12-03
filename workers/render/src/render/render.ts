import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planDurationSec, type CaptionStyle, type EditPlan } from '@replicut/schemas';
import { buildAss } from './captions.js';
import { renderTitles } from './motion.js';
import {
  ENCODE_ARGS,
  OUT,
  buildGraph,
  segmentTimes,
  type FacePoint,
  type SourceInfo,
} from './graph.js';

const exec = promisify(execFile);

/** Vendored caption fonts (OFL), so captions look the same everywhere. */
export const FONTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fonts');

/**
 * A fontconfig file that sees only the vendored fonts. libass otherwise falls back to whatever
 * the machine has installed, so captions (Tamil fallback especially) would differ per machine.
 */
async function isolatedFontconfig(dir: string): Promise<string> {
  const path = join(dir, 'fonts.conf');
  await writeFile(
    path,
    `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n` +
      `  <dir>${FONTS_DIR}</dir>\n  <cachedir>${join(dir, 'fc-cache')}</cachedir>\n</fontconfig>\n`,
  );
  return path;
}

export interface ProbeInfo extends SourceInfo {
  durationSec: number;
  fps: number;
  bytes: number;
}

export async function probe(path: string): Promise<ProbeInfo> {
  const { stdout } = await exec('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    path,
  ]);
  const data = JSON.parse(stdout) as {
    format: { duration?: string; size?: string };
    streams: { codec_type: string; width?: number; height?: number; avg_frame_rate?: string }[];
  };
  const video = data.streams.find((s) => s.codec_type === 'video');
  if (!video?.width || !video.height) throw new Error('source has no video stream');
  const [num, den] = (video.avg_frame_rate ?? '30/1').split('/').map(Number);
  return {
    width: video.width,
    height: video.height,
    hasAudio: data.streams.some((s) => s.codec_type === 'audio'),
    durationSec: Number(data.format.duration ?? 0),
    fps: num && den ? num / den : OUT.fps,
    bytes: Number(data.format.size ?? 0),
  };
}

export interface RenderFiles {
  source: string;
  lut: string | null;
  music: string | null;
  output: string;
  /** Subject matte of the source (engine 3), when the plan replaces backgrounds. */
  matte?: string | null;
  /** Downloaded backdrop and B-roll images by asset id. */
  backdrops?: Record<string, string>;
  /** Downloaded moving clips (image-to-video) of animated plates, by asset id. */
  clips?: Record<string, string>;
}

export interface RenderOptions {
  /** Caption look; null burns in no captions. */
  captionStyle?: CaptionStyle | null;
  onProgress?: (pct: number) => void;
  /** Internal URLs of generated images (stickers) by asset id. */
  assetUrls?: Record<string, string>;
}

/**
 * Renders an EditPlan with FFmpeg (and Remotion for motion-graphics titles). Reads only the source, the LUT and the music track: the
 * reference never reaches the renderer (PRD 7.8). Calls `onProgress` with 0-100.
 */
export async function render(
  plan: EditPlan,
  faceTrack: FacePoint[],
  files: RenderFiles,
  opts: RenderOptions = {},
): Promise<ProbeInfo> {
  const onProgress = opts.onProgress ?? (() => {});
  const source = await probe(files.source);
  for (const [i, s] of plan.segments.entries()) {
    if (s.out > source.durationSec + 0.05) {
      throw new Error(
        `segment ${i} ends at ${s.out} s, after the source (${source.durationSec} s)`,
      );
    }
  }
  const inputs = ['-i', files.source];
  if (files.music) inputs.push('-i', files.music);
  let assPath: string | null = null;
  if (opts.captionStyle) {
    const { starts, ends } = segmentTimes(plan);
    const ass = buildAss(plan, starts, ends, opts.captionStyle);
    if (ass) {
      assPath = `${files.output}.ass`;
      await writeFile(assPath, ass);
    }
  }
  // Motion graphics: each overlay as a short transparent clip, overlaid in its window. Particles
  // go down first so text and cards sit on top of them.
  const overlays = [...(plan.overlays ?? [])].sort(
    (a, b) => Number(b.type === 'particles') - Number(a.type === 'particles'),
  );
  const clips = await renderTitles(overlays, `${files.output}.titles`, opts.assetUrls ?? {});
  const firstTitle = inputs.length / 2;
  for (const clip of clips) inputs.push('-i', clip);
  const titles = overlays.map((o, k) => ({
    input: firstTitle + k,
    at: o.at,
    until: o.until,
    behind: o.type === 'title' && o.behind === true,
  }));
  // Background replacement needs the matte and every backdrop; otherwise the source stays as shot.
  const swaps = (plan.backgrounds ?? []).filter((b) => files.backdrops?.[b.assetId]);
  const cutaways = (plan.broll ?? []).filter((b) => files.backdrops?.[b.assetId]);
  // Every input so far is a plain `-i path` pair.
  let next = inputs.length / 2;
  const still = (b: { at: number; until: number; assetId: string }) => {
    const clip = files.clips?.[b.assetId];
    if (clip) {
      // The generated clip loops for as long as the window lasts.
      inputs.push('-stream_loop', '-1', '-t', String(Math.ceil(b.until - b.at + 1)), '-i', clip);
      return next++;
    }
    inputs.push(
      '-loop',
      '1',
      '-framerate',
      String(OUT.fps),
      '-t',
      String(Math.ceil(b.until - b.at + 1)),
      '-i',
      files.backdrops?.[b.assetId] ?? '',
    );
    return next++;
  };
  // A moving clip already has its own camera move; the still's push or drift is only for stills.
  const motionOf = (b: { assetId: string; motion: 'still' | 'push' | 'drift' }) =>
    files.clips?.[b.assetId] ? ('still' as const) : b.motion;
  let matteInput: number | null = null;
  const backgrounds: NonNullable<Parameters<typeof buildGraph>[0]['backgrounds']> = [];
  if (files.matte && (swaps.length || titles.some((t) => t.behind))) {
    matteInput = next++;
    inputs.push('-i', files.matte);
    for (const b of swaps)
      backgrounds.push({ input: still(b), at: b.at, until: b.until, motion: motionOf(b) });
  }
  const broll = cutaways.map((b) => ({
    input: still(b),
    at: b.at,
    until: b.until,
    motion: motionOf(b),
  }));
  const { graph, video, audio } = buildGraph({
    plan,
    source,
    faceTrack,
    musicInput: files.music ? 1 : null,
    lutPath: files.lut,
    assPath,
    fontsDir: FONTS_DIR,
    titles,
    matteInput,
    backgrounds,
    broll,
  });
  const totalUs = planDurationSec(plan) * 1e6;
  const fontconfig = await isolatedFontconfig(dirname(files.output));

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        ...inputs,
        '-filter_complex',
        graph,
        '-map',
        `[${video}]`,
        '-map',
        `[${audio}]`,
        ...ENCODE_ARGS,
        '-progress',
        'pipe:1',
        '-nostats',
        files.output,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, FONTCONFIG_FILE: fontconfig },
      },
    );
    let stderr = '';
    proc.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.stdout.on('data', (d: Buffer) => {
      const m = /out_time_us=(\d+)/.exec(d.toString());
      if (m?.[1]) onProgress(Math.min(99, Math.round((Number(m[1]) / totalUs) * 100)));
    });
    proc.on('error', reject);
    proc.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-800)}`)),
    );
  });
  onProgress(100);
  return probe(files.output);
}
