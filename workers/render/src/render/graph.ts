import { overlapSec, planDurationSec, segmentFrames, type EditPlan } from '@replicut/schemas';
import { TRANSITIONS, effectFilters } from './effects.js';

/** Output format (PRD RN-7). */
export const OUT = { w: 1080, h: 1920, fps: 30 } as const;

export interface FacePoint {
  t: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SourceInfo {
  width: number;
  height: number;
  hasAudio: boolean;
}

export interface GraphInputs {
  plan: EditPlan;
  source: SourceInfo;
  faceTrack: FacePoint[];
  /** Input index of the LUT-less music track, or null without music. */
  musicInput: number | null;
  /** Path of the .cube LUT, or null. */
  lutPath: string | null;
  /** ASS captions to burn in, and the directory of the caption fonts. */
  assPath: string | null;
  fontsDir: string;
}

type Segment = EditPlan['segments'][number];

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Escapes a path for a filtergraph option value in single quotes. */
const filterPath = (p: string) =>
  p.replaceAll('\\', '/').replaceAll(':', '\\:').replaceAll("'", "\\'");

/** Start and end of each segment in the output, with overlapping transitions. */
export function segmentTimes(plan: EditPlan): { starts: number[]; ends: number[] } {
  const starts: number[] = [];
  const ends: number[] = [];
  let t = 0;
  plan.segments.forEach((s, i) => {
    const dur = segmentFrames(s) / OUT.fps;
    starts.push(r3(t));
    ends.push(r3(t + dur));
    t += dur - overlapSec(plan, i);
  });
  return { starts, ends };
}

export { segmentFrames };

/** atempo only accepts 0.5-2.0 per instance; chain instances for other speeds. */
export function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let rest = speed;
  while (rest > 2) {
    out.push('atempo=2');
    rest /= 2;
  }
  while (rest < 0.5) {
    out.push('atempo=0.5');
    rest /= 0.5;
  }
  if (Math.abs(rest - 1) > 1e-6) out.push(`atempo=${r3(rest)}`);
  return out;
}

/** Largest 9:16 window that fits the source, divided by the crop scale (zoom in). */
export function cropSize(source: SourceInfo, scale: number): { w: number; h: number } {
  const baseW = Math.min(source.width, (source.height * 9) / 16);
  const w = Math.floor(baseW / scale / 2) * 2;
  const h = Math.floor((w * 16) / 9 / 2) * 2;
  return { w, h: Math.min(h, source.height - (source.height % 2)) };
}

/** Face centre over time inside one segment, smoothed with a centred 3-point average. */
function faceKeyframes(track: FacePoint[], s: Segment): { t: number; cx: number; cy: number }[] {
  const inside = track.filter((p) => p.t >= s.in - 0.5 && p.t <= s.out + 0.5);
  const centres = inside.map((p) => ({ t: p.t, cx: p.x + p.w / 2, cy: p.y + p.h / 2 }));
  return centres.map((c, i) => {
    const near = centres.slice(Math.max(0, i - 1), i + 2);
    return {
      // Segment-local output time: the filter's t starts at 0 after trim and speed change.
      t: (c.t - s.in) / s.speed,
      cx: near.reduce((a, b) => a + b.cx, 0) / near.length,
      cy: near.reduce((a, b) => a + b.cy, 0) / near.length,
    };
  });
}

/**
 * Piecewise-linear expression of `t` through keyframes, as a flat sum of gated terms (no deep
 * nesting, which FFmpeg's expression parser limits).
 */
export function piecewise(points: { t: number; v: number }[]): string {
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last) return '0';
  if (points.length === 1) return String(r3(first.v));
  const terms = [`lt(t,${r3(first.t)})*${r3(first.v)}`];
  points.slice(0, -1).forEach((a, i) => {
    const b = points[i + 1];
    if (!b || b.t <= a.t) return;
    const slope = (b.v - a.v) / (b.t - a.t);
    terms.push(`gte(t,${r3(a.t)})*lt(t,${r3(b.t)})*(${r3(a.v)}+${r3(slope)}*(t-${r3(a.t)}))`);
  });
  terms.push(`gte(t,${r3(last.t)})*${r3(last.v)}`);
  return terms.join('+');
}

/** crop=… for one segment: face-following when the plan asks and a face is known. */
export function cropFilter(s: Segment, source: SourceInfo, track: FacePoint[]): string {
  const { w, h } = cropSize(source, s.crop.scale);
  const maxX = source.width - w;
  const maxY = source.height - h;
  const keys = s.crop.mode === 'face' ? faceKeyframes(track, s) : [];
  if (keys.length === 0) {
    return `crop=${w}:${h}:${Math.round(maxX / 2)}:${Math.round(maxY / 2)}`;
  }
  // Face centre in the middle horizontally, a little above centre vertically (headroom).
  const x = piecewise(keys.map((k) => ({ t: k.t, v: k.cx * source.width - w / 2 })));
  const y = piecewise(keys.map((k) => ({ t: k.t, v: k.cy * source.height - h * 0.4 })));
  return `crop=${w}:${h}:x='max(0,min(${maxX},${x}))':y='max(0,min(${maxY},${y}))'`;
}

/** The whole filter graph: per-segment chains, joins, colour, captions, music and ducking. */
export function buildGraph(inp: GraphInputs): { graph: string; video: string; audio: string } {
  const parts: string[] = [];
  const { plan, source } = inp;
  plan.segments.forEach((s, i) => {
    const frames = segmentFrames(s);
    const seconds = r3(frames / OUT.fps);
    const effects = effectFilters(s.effects, seconds);
    parts.push(
      [
        `[0:v]fps=${OUT.fps}`,
        `trim=start=${r3(s.in)}:end=${r3(s.out)}`,
        `setpts=(PTS-STARTPTS)/${r3(s.speed)}`,
        `fps=${OUT.fps}`,
        cropFilter(s, source, inp.faceTrack),
        `scale=${OUT.w}:${OUT.h}:flags=lanczos`,
        'setsar=1',
        ...effects,
        // Effects that scale (shake) can change the sample aspect ratio; concat needs 1:1.
        'setsar=1',
        `trim=end_frame=${frames}`,
        'setpts=PTS-STARTPTS',
        // concat outputs the AV timebase; xfade needs both inputs on the same one.
        'settb=AVTB',
        `format=yuv420p[v${i}]`,
      ].join(','),
    );
    if (source.hasAudio) {
      parts.push(
        [
          `[0:a]atrim=start=${r3(s.in)}:end=${r3(s.out)}`,
          'asetpts=PTS-STARTPTS',
          ...atempoChain(s.speed),
          'aresample=48000',
          'aformat=channel_layouts=stereo',
          `apad=whole_dur=${seconds}`,
          `atrim=end=${seconds}[a${i}]`,
        ].join(','),
      );
    } else {
      parts.push(`anullsrc=r=48000:cl=stereo,atrim=end=${seconds}[a${i}]`);
    }
  });

  // Join segments: plain cuts concatenate; other transitions crossfade (PRD RN-5).
  let video = 'v0';
  let speech = 'a0';
  let length = 0;
  plan.segments.forEach((s, i) => {
    if (i === 0) {
      length = segmentFrames(s) / OUT.fps;
      return;
    }
    const overlap = overlapSec(plan, i - 1);
    const kind = plan.segments[i - 1]?.transitionOut?.type;
    const xfade = kind ? TRANSITIONS[kind] : null;
    const dur = segmentFrames(s) / OUT.fps;
    if (xfade && overlap > 0) {
      parts.push(
        `[${video}][v${i}]xfade=transition=${xfade}:duration=${r3(overlap)}:offset=${r3(length - overlap)}[jv${i}]`,
      );
      parts.push(`[${speech}][a${i}]acrossfade=d=${r3(overlap)}:c1=tri:c2=tri[ja${i}]`);
      length += dur - overlap;
    } else {
      parts.push(`[${video}][${speech}][v${i}][a${i}]concat=n=2:v=1:a=1[jv${i}][ja${i}]`);
      length += dur;
    }
    video = `jv${i}`;
    speech = `ja${i}`;
  });

  if (inp.lutPath && plan.color) {
    parts.push(
      `[${video}]split[vbase][vlut];[vlut]lut3d=file='${filterPath(inp.lutPath)}':interp=tetrahedral[vgraded];` +
        `[vbase][vgraded]blend=all_mode=normal:all_opacity=${r3(plan.color.strength)}[vcolor]`,
    );
    video = 'vcolor';
  }
  if (inp.assPath) {
    parts.push(
      `[${video}]ass=filename='${filterPath(inp.assPath)}':fontsdir='${filterPath(inp.fontsDir)}'[vcap]`,
    );
    video = 'vcap';
  }

  let audio = speech;
  if (inp.musicInput !== null && plan.music) {
    const total = r3(planDurationSec(plan));
    parts.push(
      `[${inp.musicInput}:a]aloop=loop=-1:size=2147483647,atrim=end=${total},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${plan.music.gainDb}dB[music]`,
    );
    if (plan.music.duck) {
      // Duck the music whenever there is speech (PRD RN-6: speech >= 10 dB above music).
      parts.push(
        `[${speech}]asplit[speechmix][speechkey];` +
          '[music][speechkey]sidechaincompress=threshold=0.01:ratio=20:attack=10:release=250:makeup=1[ducked];' +
          '[speechmix][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[mix]',
      );
    } else {
      parts.push(
        `[${speech}][music]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[mix]`,
      );
    }
    audio = 'mix';
  }
  return { graph: parts.join(';'), video, audio };
}

/** Encoder settings for RN-7: H.264 High, yuv420p, 30 fps, AAC 48 kHz, <= 100 MB for 90 s. */
export const ENCODE_ARGS = [
  '-c:v',
  'libx264',
  '-profile:v',
  'high',
  '-preset',
  'medium',
  '-crf',
  '20',
  '-maxrate',
  '7500k',
  '-bufsize',
  '15000k',
  '-pix_fmt',
  'yuv420p',
  '-r',
  String(OUT.fps),
  '-c:a',
  'aac',
  '-b:a',
  '160k',
  '-ar',
  '48000',
  '-ac',
  '2',
  '-movflags',
  '+faststart',
];
