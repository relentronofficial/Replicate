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
type Caption = NonNullable<Segment['caption']>;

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

/**
 * Splits kept ranges into shots of about `target` s. A shot never ends inside a word: it ends at
 * the word gap nearest the target. Stops at the Reel length cap.
 */
export function splitShots(
  ranges: [number, number][],
  words: Word[],
  target: number,
): [number, number][] {
  const shots: [number, number][] = [];
  let total = 0;
  for (const [rs, re] of ranges) {
    let start = rs;
    while (start < re - 0.05 && total < MAX_REEL_SEC) {
      let end = Math.min(re, start + target);
      const cutWord = words.find((w) => w.s < end && w.e > end);
      if (cutWord) {
        // The nearer of the word's two edges, as long as the shot stays at least 1 s.
        const before = cutWord.s;
        end = end - before < cutWord.e - end && before - start >= 1 ? before : cutWord.e;
        end = Math.min(re, end);
      }
      if (re - end < 0.8) end = re; // no tiny leftovers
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

const graphemes = (text: string) =>
  [...new Intl.Segmenter('ta', { granularity: 'grapheme' }).segment(text)].length;

/** Lines of up to `perLine` words and 30 visible characters; a longer single word is cut. */
export function wrapWords(words: string[], perLine: number): string[] {
  const lines: string[] = [];
  let line: string[] = [];
  for (const w of words) {
    const next = [...line, w].join(' ');
    if (
      line.length > 0 &&
      (line.length >= perLine || graphemes(next) > PLAN_LIMITS.maxCaptionChars)
    ) {
      lines.push(line.join(' '));
      line = [];
    }
    line.push(
      graphemes(w) > PLAN_LIMITS.maxCaptionChars
        ? [...new Intl.Segmenter('ta', { granularity: 'grapheme' }).segment(w)]
            .slice(0, PLAN_LIMITS.maxCaptionChars)
            .map((g) => g.segment)
            .join('')
        : w,
    );
  }
  if (line.length) lines.push(line.join(' '));
  return lines;
}

/**
 * Word-timed caption cues for one shot (times from the measured word times): a new cue after a
 * pause of 0.4 s or when the cue holds `linesPerCue` lines of `perLine` words. Times are seconds
 * from the shot's start in the output.
 */
export function captionCues(
  words: Word[],
  shot: { in: number; out: number; speed: number },
  perLine: number,
  linesPerCue: number,
): NonNullable<Caption['cues']> {
  const dur = (shot.out - shot.in) / shot.speed;
  const t = (x: number) => r3(Math.min(dur, Math.max(0, (x - shot.in) / shot.speed)));
  const groups: Word[][] = [];
  for (const w of words) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    if (group && last && w.s - last.e < 0.4 && group.length < perLine * linesPerCue) group.push(w);
    else groups.push([w]);
  }
  const cues = groups.flatMap((g, k) => {
    const first = g[0];
    const last = g.at(-1);
    if (!first || !last) return [];
    const next = groups[k + 1]?.[0];
    // A cue stays up until the next one (or 0.6 s after its last word); the last holds to the cut.
    const end = next ? Math.min(next.s, last.e + 0.6) : shot.out;
    return [
      {
        at: t(first.s),
        until: t(end),
        words: g.map((w) => ({ w: w.w, at: t(w.s) })),
        lines: wrapWords(
          g.map((w) => w.w),
          perLine,
        ).slice(0, PLAN_LIMITS.maxCaptionLines),
      },
    ];
  });
  return cues.filter((c) => c.until - c.at >= 0.05 && c.lines.length > 0);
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
  const shots = splitShots(keptRanges(content), content.transcript, shotTarget);
  const total = shots.reduce((s, [a, b]) => s + b - a, 0);
  if (total < PLAN_LIMITS.minSec) {
    throw new PlanImpossible(
      `only ${total.toFixed(1)} s of usable footage; a Reel needs ${PLAN_LIMITS.minSec} s`,
    );
  }

  const faces = (content.faceTrack ?? []).length > 0;
  const zooms =
    style.effects !== 'unknown' &&
    style.effects.some((e) => ['punchZoom', 'zoomIn', 'zoomOut'].includes(e.type));
  // Alternate framing unless the reference holds long, static shots.
  const alternate = editing?.pace !== 'very-slow' || zooms;
  const closeUp = editing && ['fast', 'very-fast'].includes(editing.pace) ? 1.12 : 1.18;
  const showCaptions = captions === 'unknown' || captions.enabled;
  const caseMode = captions !== 'unknown' && captions.enabled ? captions.case : 'sentence';
  const highlights = new Set(content.keyPhrases.flatMap((p) => p.toLowerCase().split(/\s+/)));

  // Kinetic captions (one or two words per line) show one line at a time; others up to two.
  const linesPerCue = perLine <= 2 ? 1 : 2;
  const segments: Segment[] = shots.map(([s, e], i) => {
    const spoken = content.transcript
      .filter((w) => w.s >= s - 0.05 && w.e <= e + 0.05)
      .map((w) => ({ ...w, w: applyCase(w.w, caseMode) }));
    const cues = showCaptions
      ? captionCues(spoken, { in: s, out: e, speed: 1 }, perLine, linesPerCue)
      : [];
    const highlight = (words: string[]) =>
      words.filter((w) => highlights.has(w.toLowerCase())).slice(0, 3);
    const [firstCue] = cues;
    return {
      src: 'source',
      in: s,
      out: e,
      speed: 1,
      // Jump cuts alternate the framing (wide, then closer), as Reel editors do to hide them.
      crop: { mode: faces ? 'face' : 'center', scale: alternate && i % 2 === 1 ? closeUp : 1 },
      ...(firstCue
        ? {
            caption: {
              lines: firstCue.lines,
              highlight: highlight(spoken.map((w) => w.w)),
              style: 'ref',
              anim: captions !== 'unknown' && captions.enabled ? captions.animation : 'pop',
              cues: cues.map((c) => {
                const words = c.lines.join(' ').split(/\s+/);
                const h = highlight(words);
                return h.length ? { ...c, highlight: h } : c;
              }),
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
    // Then every other shot (the wide ones first), so effects spread over the whole Reel.
    ...segments.map((_, i) => i).filter((i) => i % 2 === 0),
    ...segments.map((_, i) => i).filter((i) => i % 2 === 1),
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
