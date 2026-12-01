import {
  PLAN_LIMITS,
  validatePlan,
  type ContentDNA,
  type EditPlan,
  type EffectType,
  type StyleDNA,
  type TransitionType,
} from '@replicut/schemas';

type Segment = EditPlan['segments'][number];
type Word = ContentDNA['transcript'][number];

/** Thrown when no valid plan exists for this source (e.g. under 7 s of usable footage). */
export class PlanImpossible extends Error {}

const MAX_REEL_SEC = 60;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Source ranges to keep: everything except silences >= 0.5 s and filler words. */
export function keptRanges(content: ContentDNA): [number, number][] {
  const cuts = [
    ...content.silences.map((s) => [s.s + 0.1, s.e - 0.1] as [number, number]),
    ...(content.fillers ?? [])
      .filter((f) => f.e - f.s >= 0.15)
      .map((f) => [f.s, f.e] as [number, number]),
  ]
    .filter(([s, e]) => e - s > 0.05)
    .sort((a, b) => a[0] - b[0]);
  const ranges: [number, number][] = [];
  let at = 0;
  for (const [s, e] of cuts) {
    if (s > at) ranges.push([at, s]);
    at = Math.max(at, e);
  }
  if (content.durationSec > at) ranges.push([at, content.durationSec]);
  return ranges.filter(([s, e]) => e - s >= 0.3).map(([s, e]) => [r3(s), r3(e)]);
}

/** Splits kept ranges into shots of about `target` s, at word gaps, with at most `maxWords` words. */
export function splitShots(
  ranges: [number, number][],
  words: Word[],
  target: number,
  maxWords: number,
): [number, number][] {
  const shots: [number, number][] = [];
  let total = 0;
  for (const [rs, re] of ranges) {
    let start = rs;
    while (start < re - 0.05 && total < MAX_REEL_SEC) {
      let end = Math.min(re, start + target);
      const inside = words.filter((w) => w.s >= start && w.s < re);
      if (inside.length > maxWords) {
        // End after the last allowed word, unless the shot is already long enough.
        const limit = inside[maxWords - 1]?.e ?? end;
        end = Math.min(end, Math.max(limit, start + 0.6));
      }
      // Never end in the middle of a word.
      const cutWord = words.find((w) => w.s < end && w.e > end);
      if (cutWord) end = Math.min(re, cutWord.e);
      if (re - end < 0.6) end = re; // no tiny leftovers
      end = Math.min(end, start + (MAX_REEL_SEC - total));
      shots.push([r3(start), r3(end)]);
      total += end - start;
      start = end;
    }
  }
  return shots;
}

function applyCase(text: string, mode: string): string {
  if (mode === 'upper') return text.toUpperCase();
  if (mode === 'lower') return text.toLowerCase();
  return text;
}

/** Up to two caption lines (<= 30 visible characters) from the words spoken in a shot. */
function captionLines(words: string[], perLine: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < words.length && lines.length < 2; i += perLine) {
    let line = words.slice(i, i + perLine).join(' ');
    while ([...line].length > PLAN_LIMITS.maxCaptionChars && line.includes(' '))
      line = line.slice(0, line.lastIndexOf(' '));
    if ([...line].length <= PLAN_LIMITS.maxCaptionChars) lines.push(line);
  }
  return lines;
}

/** Distributes transition types over the joins by share (largest remainder, deterministic). */
function transitionSequence(style: StyleDNA, joins: number): TransitionType[] {
  const list =
    style.transitions === 'unknown' || style.transitions.length === 0
      ? [{ type: 'cut' as const, share: 1 }]
      : style.transitions;
  const total = list.reduce((s, t) => s + t.share, 0) || 1;
  const counts = list.map((t) => ({
    type: t.type,
    n: Math.floor((t.share / total) * joins),
    rest: ((t.share / total) * joins) % 1,
  }));
  let left = joins - counts.reduce((s, c) => s + c.n, 0);
  [...counts]
    .sort((a, b) => b.rest - a.rest)
    .forEach((c) => {
      if (left > 0) {
        c.n++;
        left--;
      }
    });
  // Spread the non-cut transitions evenly over the joins.
  const special = counts
    .filter((c) => c.type !== 'cut')
    .flatMap((c) => Array.from({ length: c.n }, () => c.type));
  const seq: TransitionType[] = Array.from({ length: joins }, () => 'cut');
  special.forEach((type, k) => {
    seq[Math.min(joins - 1, Math.floor(((k + 0.5) * joins) / special.length))] = type;
  });
  return seq;
}

const TRANSITION_SEC: Partial<Record<TransitionType, number>> = {
  fade: 0.4,
  whip: 0.25,
  zoom: 0.25,
  flash: 0.2,
};

/**
 * Deterministic planner (offline mode, and the reference behaviour for tests): cut silences and
 * fillers, cut shots at the reference's pace on word gaps, caption the spoken words, place the
 * reference's effects on story beats (hook first, PRD PL-2) and its transitions by share.
 */
export function heuristicPlan(style: StyleDNA, content: ContentDNA): EditPlan {
  const editing = style.editing === 'unknown' ? null : style.editing;
  const captions = style.captions;
  const perLine = captions !== 'unknown' && captions.enabled ? captions.wordsPerLine : 3;
  const shotTarget = Math.min(6, Math.max(1, editing?.avgShotSec ?? 2.5));
  const shots = splitShots(keptRanges(content), content.transcript, shotTarget, perLine * 2);
  const total = shots.reduce((s, [a, b]) => s + b - a, 0);
  if (total < PLAN_LIMITS.minSec) {
    throw new PlanImpossible(
      `only ${total.toFixed(1)} s of usable footage; a Reel needs ${PLAN_LIMITS.minSec} s`,
    );
  }

  const faces = (content.faceTrack ?? []).length > 0;
  const varyScale = editing ? ['fast', 'very-fast'].includes(editing.pace) : false;
  const showCaptions = captions === 'unknown' || captions.enabled;
  const caseMode = captions !== 'unknown' && captions.enabled ? captions.case : 'sentence';
  const highlights = new Set(content.keyPhrases.flatMap((p) => p.toLowerCase().split(/\s+/)));

  const segments: Segment[] = shots.map(([s, e], i) => {
    const words = content.transcript
      .filter((w) => w.s >= s - 0.05 && w.e <= e + 0.05)
      .map((w) => applyCase(w.w, caseMode));
    const lines = showCaptions ? captionLines(words, perLine) : [];
    return {
      src: 'source',
      in: s,
      out: e,
      speed: 1,
      crop: { mode: faces ? 'face' : 'center', scale: varyScale && i % 2 === 1 ? 1.12 : 1 },
      ...(lines.length
        ? {
            caption: {
              lines,
              highlight: words.filter((w) => highlights.has(w.toLowerCase())).slice(0, 3),
              style: 'ref',
              anim: captions !== 'unknown' && captions.enabled ? captions.animation : 'pop',
            },
          }
        : {}),
    };
  });

  // Effects on beats: the segment holding each beat's start, hook first (PRD PL-2).
  const effectList =
    style.effects === 'unknown' || style.effects.length === 0
      ? [{ type: 'punchZoom' as EffectType, perMin: 1, intensity: 0.4 }]
      : style.effects;
  const beatStarts = [...content.beats]
    .sort((a, b) => (a.beat === 'hook' ? -1 : b.beat === 'hook' ? 1 : a.s - b.s))
    .map((b) => b.s);
  const slots = [
    ...beatStarts.map((t) => segments.findIndex((sg) => sg.in <= t + 0.05 && sg.out > t)),
    ...segments.map((_, i) => i),
  ].filter((i, k, all) => i >= 0 && all.indexOf(i) === k);
  const minutes = total / 60;
  // At most every other shot carries an effect, however busy the reference measured.
  const budget = Math.max(1, Math.floor(segments.length / 2));
  let next = 0;
  for (const e of [...effectList].sort((a, b) =>
    a.type === 'punchZoom' ? -1 : b.type === 'punchZoom' ? 1 : 0,
  )) {
    const count = Math.max(e.type === 'punchZoom' ? 1 : 0, Math.round(e.perMin * minutes));
    for (let k = 0; k < count && next < slots.length && next < budget; k++, next++) {
      const sg = segments[slots[next] ?? -1];
      if (!sg) continue;
      const beat = beatStarts.find((t) => sg.in <= t + 0.05 && sg.out > t);
      const at =
        e.type === 'zoomIn' || e.type === 'zoomOut'
          ? 0
          : r3(Math.max(0, (beat ?? sg.in) - sg.in) + 0.05);
      sg.effects = [
        { type: e.type, at: Math.min(at, sg.out - sg.in - 0.05), intensity: e.intensity },
      ];
    }
  }

  // Transitions by the reference's shares, when both shots are long enough.
  transitionSequence(style, segments.length - 1).forEach((type, i) => {
    const dur = TRANSITION_SEC[type];
    const a = segments[i];
    const b = segments[i + 1];
    if (dur && a && b && a.out - a.in > dur * 2 + 0.1 && b.out - b.in > dur * 2 + 0.1)
      a.transitionOut = { type, dur };
  });

  const lut = style.visual !== 'unknown' ? style.visual.lut3d : undefined;
  const plan: EditPlan = {
    version: 1,
    output: { w: 1080, h: 1920, fps: 30 },
    segments,
    ...(lut ? { color: { lut3d: lut, strength: 0.8 } } : {}),
  };
  if (validatePlan(plan, { sourceDurationSec: content.durationSec }).length > 0) {
    // Crossfades shorten the Reel; drop them rather than fail.
    plan.segments.forEach((s) => delete s.transitionOut);
  }
  const errors = validatePlan(plan, { sourceDurationSec: content.durationSec });
  if (errors.length) throw new PlanImpossible(errors.join('; '));
  return plan;
}
