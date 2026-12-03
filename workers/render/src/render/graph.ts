import {
  overlapSec,
  planDurationSec,
  segmentFrames,
  type EditPlan,
  type SfxKind,
} from '@replicut/schemas';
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
  /** Transparent title clips (Remotion): input index and output window, in plan order. */
  titles?: { input: number; at: number; until: number; behind?: boolean }[];
  /**
   * Background replacement (engine 3): the subject matte's input index, and each backdrop image's
   * input index with its output window and camera move. Ignored without a matte.
   */
  matteInput?: number | null;
  backgrounds?: { input: number; at: number; until: number; motion: 'still' | 'push' | 'drift' }[];
  /** B-roll cutaways: full-frame image input, output window and camera move. */
  broll?: { input: number; at: number; until: number; motion: 'still' | 'push' | 'drift' }[];
}

/** A still image input as a moving 1080x1920 clip that starts at `at` seconds of the output. */
function plate(
  input: number,
  at: number,
  until: number,
  motion: 'still' | 'push' | 'drift',
  label: string,
): string {
  const len = r3(until - at);
  return [
    `[${input}:v]fps=${OUT.fps}`,
    `trim=duration=${len}`,
    'setpts=PTS-STARTPTS',
    `scale=${OUT.w}:${OUT.h}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${OUT.w}:${OUT.h}`,
    'setsar=1',
    ...backdropMotion(motion, len),
    'setsar=1',
    `setpts=PTS+${r3(at)}/TB`,
    `format=yuv420p[${label}]`,
  ].join(',');
}

/** Effects that move the picture, applied to the matte too so it stays on the speaker. */
const GEOMETRY_EFFECTS: ReadonlySet<string> = new Set(['punchZoom', 'zoomIn', 'zoomOut', 'shake']);

/** Camera move over a backdrop of `len` seconds (local time t from 0). */
function backdropMotion(motion: 'still' | 'push' | 'drift', len: number): string[] {
  const L = r3(Math.max(len, 0.1));
  if (motion === 'push')
    return [
      `scale=w='trunc(${OUT.w}*(1+0.12*t/${L})/2)*2':h='trunc(${OUT.h}*(1+0.12*t/${L})/2)*2':eval=frame`,
      `crop=${OUT.w}:${OUT.h}:(in_w-${OUT.w})/2:(in_h-${OUT.h})/2`,
    ];
  if (motion === 'drift')
    return [
      `scale=${Math.round(OUT.w * 1.16)}:${Math.round(OUT.h * 1.16)}`,
      `crop=${OUT.w}:${OUT.h}:x='(in_w-${OUT.w})*min(1,t/${L})':y=(in_h-${OUT.h})/2`,
    ];
  return [];
}

/**
 * Sound effects as FFmpeg source filters: synthesised here, so there is no third-party audio to
 * license. Each returns a mono chain of about its natural length.
 */
export const SFX: Record<SfxKind, string> = {
  pop: "aevalsrc='0.9*sin(2*PI*(1100-700*t/0.09)*t)*exp(-t*38)':s=48000:d=0.14",
  ding: "aevalsrc='0.45*(sin(2*PI*1568*t)+0.6*sin(2*PI*2352*t)+0.3*sin(2*PI*3136*t))*exp(-t*5)':s=48000:d=0.9",
  boom: "aevalsrc='1.0*sin(2*PI*(70-35*t)*t)*exp(-t*4.5)+0.25*sin(2*PI*140*t)*exp(-t*9)':s=48000:d=0.8",
  whoosh:
    'anoisesrc=d=0.5:c=pink:a=0.9:r=48000,highpass=f=400,lowpass=f=6000,' +
    'afade=t=in:d=0.32:curve=exp,afade=t=out:st=0.32:d=0.18:curve=exp',
  riser:
    'anoisesrc=d=1.1:c=white:a=0.5:r=48000,bandpass=f=2500:width_type=o:w=2,' +
    'afade=t=in:d=1.0:curve=qsin,afade=t=out:st=1.0:d=0.1',
  // A button tap.
  click: 'anoisesrc=d=0.05:c=white:a=0.9:r=48000,highpass=f=2500,afade=t=out:d=0.05:curve=exp',
  // Keyboard clatter under a typewriter title: a key every 75 ms for 0.8 s.
  typing: "aevalsrc='(random(0)*2-1)*0.7*exp(-mod(t,0.075)*110)':s=48000:d=0.8,highpass=f=1800",
};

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
  const swaps = inp.matteInput != null ? (inp.backgrounds ?? []) : [];
  const behind = inp.matteInput != null ? (inp.titles ?? []).filter((t) => t.behind) : [];
  const needMatte = swaps.length > 0 || behind.length > 0;
  plan.segments.forEach((s, i) => {
    const frames = segmentFrames(s);
    const seconds = r3(frames / OUT.fps);
    const effects = effectFilters(s.effects, seconds);
    if (needMatte) {
      // The matte follows the same trims, crops and moves as the picture.
      const moves = effectFilters(
        s.effects?.filter((e) => GEOMETRY_EFFECTS.has(e.type)),
        seconds,
      );
      parts.push(
        [
          `[${inp.matteInput}:v]fps=${OUT.fps}`,
          `trim=start=${r3(s.in)}:end=${r3(s.out)}`,
          `setpts=(PTS-STARTPTS)/${r3(s.speed)}`,
          `fps=${OUT.fps}`,
          'format=gray',
          `scale=${source.width}:${source.height}:flags=bilinear`,
          cropFilter(s, source, inp.faceTrack),
          `scale=${OUT.w}:${OUT.h}:flags=bilinear`,
          'setsar=1',
          ...moves,
          'setsar=1',
          `trim=end_frame=${frames}`,
          'setpts=PTS-STARTPTS',
          'settb=AVTB',
          `format=gray[m${i}]`,
        ].join(','),
      );
    }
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
  let matte = 'm0';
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
      if (needMatte)
        parts.push(
          `[${matte}][m${i}]xfade=transition=${xfade}:duration=${r3(overlap)}:offset=${r3(length - overlap)}[jm${i}]`,
        );
      length += dur - overlap;
    } else {
      parts.push(`[${video}][${speech}][v${i}][a${i}]concat=n=2:v=1:a=1[jv${i}][ja${i}]`);
      if (needMatte) parts.push(`[${matte}][m${i}]concat=n=2:v=1:a=0[jm${i}]`);
      length += dur;
    }
    video = `jv${i}`;
    speech = `ja${i}`;
    matte = `jm${i}`;
  });

  // Soft but solid edges: blur the matte a little, then pull its levels apart.
  if (needMatte) {
    const outs = [swaps.length ? '[mclean]' : '', behind.length ? '[mbehind]' : ''].join('');
    parts.push(
      `[${matte}]gblur=sigma=2,lut=y='clip((val-80)*1.7,0,255)',format=gray,` +
        `split=${outs.split('][').length}${outs}`,
    );
  }
  // Background replacement: the speaker, cut out by the matte, over each backdrop in its window.
  if (swaps.length) {
    const n = swaps.length;
    parts.push(
      `[${video}]split=2[vbase][vcut];[vcut][mclean]alphamerge,split=${n}${swaps.map((_, k) => `[fg${k}]`).join('')}`,
    );
    let base = 'vbase';
    swaps.forEach((b, k) => {
      parts.push(
        plate(b.input, b.at, b.until, b.motion, `bg${k}`) +
          `;[fg${k}]trim=start=${r3(b.at)}:end=${r3(b.until)}[fgw${k}]` +
          `;[bg${k}][fgw${k}]overlay=0:0:format=auto[swap${k}]` +
          `;[${base}][swap${k}]overlay=0:0:eof_action=pass:enable='between(t,${r3(b.at)},${r3(b.until)})'[vb${k}]`,
      );
      base = `vb${k}`;
    });
    video = base;
  }
  // B-roll cutaways cover the frame (the voice carries on underneath).
  (inp.broll ?? []).forEach((b, k) => {
    parts.push(
      plate(b.input, b.at, b.until, b.motion, `br${k}`) +
        `;[${video}][br${k}]overlay=0:0:eof_action=pass:enable='between(t,${r3(b.at)},${r3(b.until)})'[vr${k}]`,
    );
    video = `vr${k}`;
  });

  if (inp.lutPath && plan.color) {
    parts.push(
      `[${video}]split[vbase][vlut];[vlut]lut3d=file='${filterPath(inp.lutPath)}':interp=tetrahedral[vgraded];` +
        `[vbase][vgraded]blend=all_mode=normal:all_opacity=${r3(plan.color.strength)}[vcolor]`,
    );
    video = 'vcolor';
  }
  // Titles behind the speaker: keep a cut-out of the graded picture to lay back over them.
  if (behind.length) {
    parts.push(
      `[${video}]split=2[vfront][vsubj];[vsubj][mbehind]alphamerge,` +
        `split=${behind.length}${behind.map((_, k) => `[subj${k}]`).join('')}`,
    );
    video = 'vfront';
  }
  if (inp.assPath) {
    parts.push(
      `[${video}]ass=filename='${filterPath(inp.assPath)}':fontsdir='${filterPath(inp.fontsDir)}'[vcap]`,
    );
    video = 'vcap';
  }
  // Motion-graphics titles on top of everything, each only inside its window.
  (inp.titles ?? []).forEach((t, k) => {
    const window = `enable='between(t,${r3(t.at)},${r3(t.until)})'`;
    parts.push(
      `[${t.input}:v]setpts=PTS-STARTPTS+${r3(t.at)}/TB,format=yuva420p[tt${k}];` +
        `[${video}][tt${k}]overlay=0:0:eof_action=pass:${window}[vt${k}]`,
    );
    video = `vt${k}`;
    const b = behind.indexOf(t);
    if (b >= 0) {
      parts.push(
        `[subj${b}]trim=start=${r3(t.at)}:end=${r3(t.until)}[sw${b}];` +
          `[${video}][sw${b}]overlay=0:0:eof_action=pass:${window}[vs${k}]`,
      );
      video = `vs${k}`;
    }
  });

  // Sound effects under the speech, at their output times.
  const sfx = plan.sfx ?? [];
  if (sfx.length) {
    sfx.forEach((x, k) => {
      const ms = Math.round(x.at * 1000);
      parts.push(
        `${SFX[x.kind]},volume=${x.gainDb}dB,aformat=sample_rates=48000:channel_layouts=stereo,` +
          `adelay=${ms}|${ms}[sfx${k}]`,
      );
    });
    parts.push(
      `[${speech}]${sfx.map((_, k) => `[sfx${k}]`).join('')}` +
        `amix=inputs=${sfx.length + 1}:duration=first:normalize=0[speechfx]`,
    );
    speech = 'speechfx';
  }

  let audio = speech;
  if (inp.musicInput !== null && plan.music) {
    const total = r3(planDurationSec(plan));
    const start = r3(plan.music.startSec ?? 0);
    const fadeOut = r3(Math.max(0, total - 1.5));
    // From the chosen point in the track, looped to the Reel's length, levelled to -16 LUFS so
    // gainDb is the gap under the voice, with a short fade in and a fade out at the end.
    parts.push(
      `[${inp.musicInput}:a]atrim=start=${start},asetpts=PTS-STARTPTS,` +
        `aloop=loop=-1:size=2147483647,atrim=end=${total},asetpts=PTS-STARTPTS,` +
        'loudnorm=I=-16:TP=-2:LRA=11,aresample=48000,aformat=channel_layouts=stereo,' +
        `volume=${plan.music.gainDb}dB,afade=t=in:d=0.5,afade=t=out:st=${fadeOut}:d=1.5[music]`,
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
