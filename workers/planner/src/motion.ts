import type { StampChoice, TitleChoice } from '@replicut/ai';
import {
  EditPlan,
  planDurationSec,
  segmentStarts,
  type ContentDNA,
  type ReferenceTimeline,
  type StyleDNA,
  type TitleLook,
} from '@replicut/schemas';
import {
  backgroundStyleFrom,
  stickerStyleFrom,
  hasFollowCard,
  hasRunningCaptions,
  particleColour,
  particleWindows,
  referenceTitleFor,
  stampColour,
  titleStyleFrom,
} from './director.js';

/** What the reference timeline adds to the decoration (engine 5). */
export interface Direction {
  timeline?: ReferenceTimeline | null;
  stamps?: StampChoice[];
  /** Instagram handle for the follow card, without the @. */
  handle?: string | null;
  /** Generated stickers: the cue they illustrate, their asset id and the reference event. */
  stickers?: { id: string; assetId: string; ref?: number | undefined }[];
  /** Generated backdrops: the cue where each starts (or share of the video), asset id, reference event. */
  backgrounds?: { id?: string; share?: number; assetId: string; ref?: number | undefined }[];
  /** True when the source has a subject matte (titles can go behind the speaker). */
  subjectMatte?: boolean;
  /** Generated B-roll cutaways: the cue they cover, asset id and the reference event. */
  broll?: { id: string; assetId: string; ref?: number | undefined }[];
}

type Sfx = NonNullable<EditPlan['sfx']>[number];
type Overlay = NonNullable<EditPlan['overlays']>[number];

const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** About one title every 6 s, as in pro talking-head Reels. */
export const titleCountFor = (seconds: number) => Math.max(1, Math.round(seconds / 6));
const TITLE_SEC = 1.6;
const MIN_GAP_SEC = 2.5;

/** Saturation (0-1) and lightness of a #rrggbb colour. */
function hsl(hex: string): { s: number; l: number } {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return { s, l };
}

/** Title accent colour: the reference's caption highlight, else its most vivid palette colour. */
export function titleColour(style: StyleDNA): string {
  if (style.captions !== 'unknown' && style.captions.enabled && style.captions.highlightColor)
    return style.captions.highlightColor;
  const vivid = style.visual === 'unknown' ? [] : style.visual.palette;
  const best = [...vivid]
    .map((c) => ({ c, ...hsl(c) }))
    .filter((c) => c.l > 0.25 && c.l < 0.8 && c.s > 0.45)
    .sort((a, b) => b.s - a.s)[0];
  return best?.c ?? '#f4c542';
}

function titleLook(style: StyleDNA): TitleLook {
  if (style.captions !== 'unknown' && style.captions.enabled) {
    const look = style.captions.style.toLowerCase();
    if (look.includes('box')) return 'box';
    if (look.includes('gradient')) return 'gradient';
  }
  return 'glow';
}

/**
 * Keyword titles without a model: in cues spread about 6 s apart, the longest word (4+ letters,
 * key phrases first), upper case.
 */
export function ruleTitles(
  plan: EditPlan,
  keyPhrases: string[],
  wanted = titleCountFor(planDurationSec(plan)),
): TitleChoice[] {
  const keys = new Set(keyPhrases.flatMap((p) => p.toLowerCase().split(/\s+/)));
  const starts = segmentStarts(plan);
  const candidates = plan.segments.flatMap((s, i) =>
    (s.caption?.cues ?? []).flatMap((c, k) => {
      const words = c.lines
        .join(' ')
        .split(/\s+/)
        .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
        .filter((w) => [...w].length >= 4 && [...w].length <= 14);
      const key = words.find((w) => keys.has(w.toLowerCase()));
      const pick = key ?? [...words].sort((a, b) => b.length - a.length)[0];
      return pick
        ? [{ id: `${i}.${k}`, text: pick.toUpperCase(), at: (starts[i] ?? 0) + c.at, key: !!key }]
        : [];
    }),
  );
  // Key-phrase cues first, then the rest; each at least 4 s from the titles already taken.
  const taken: typeof candidates = [];
  for (const c of [...candidates.filter((c) => c.key), ...candidates.filter((c) => !c.key)]) {
    if (taken.length >= wanted) break;
    if (taken.every((t) => Math.abs(t.at - c.at) >= 4 && t.text !== c.text)) taken.push(c);
  }
  return taken.sort((a, b) => a.at - b.at).map(({ id, text }) => ({ id, text }));
}

/**
 * Turns title choices into timed overlays (at the cue, about 1.6 s, never overlapping, at least
 * 2.5 s apart), takes those cues out of the captions (the title replaces them on screen), and
 * places sound effects: a pop on each title, a whoosh on crossfades and punch zooms, a boom on
 * the hook title and a ding on the call to action. Times come from the plan, not the model.
 */
export function decorate(
  plan: EditPlan,
  style: StyleDNA,
  content: ContentDNA,
  choices: TitleChoice[],
  direction: Direction = {},
): EditPlan {
  const {
    timeline = null,
    stamps = [],
    handle = null,
    stickers = [],
    backgrounds: backdrops = [],
    broll: cutaways = [],
    subjectMatte = false,
  } = direction;
  const starts = segmentStarts(plan);
  const total = planDurationSec(plan);
  const colour = titleColour(style);
  const look = titleLook(style);
  const overlays: Overlay[] = [];
  const covered = new Set<string>();
  const cueAt = (id: string) => {
    const [seg, cue] = id.split('.').map(Number) as [number, number];
    const q = plan.segments[seg]?.caption?.cues?.[cue];
    return q ? (starts[seg] ?? 0) + q.at : null;
  };
  const sorted = choices
    .map((c) => {
      const [seg, cue] = c.id.split('.').map(Number) as [number, number];
      const q = plan.segments[seg]?.caption?.cues?.[cue];
      return q ? { ...c, at: (starts[seg] ?? 0) + q.at } : null;
    })
    .filter((c) => c !== null)
    .sort((a, b) => a.at - b.at);
  // Stamps first (rare, and they mark a key moment), then titles around them.
  for (const st of stamps) {
    const t = cueAt(st.id);
    if (t === null || !timeline) continue;
    const at = r3(t);
    const until = r3(Math.min(at + 2, total - 0.05));
    if (until - at < 0.8 || overlays.some((o) => at < o.until && o.at < until)) continue;
    overlays.push({
      type: 'stamp',
      at,
      until,
      text: st.text.toUpperCase().slice(0, 14),
      color: stampColour(timeline, st.ref),
    });
    covered.add(st.id);
  }
  let k = 0;
  for (const c of sorted) {
    const text = overlays.filter((o) => o.type !== 'particles');
    const prev = text.filter((o) => o.at <= c.at).at(-1);
    if (prev && c.at < prev.until + MIN_GAP_SEC - TITLE_SEC) continue;
    const at = r3(Math.max(c.at, prev ? prev.until + 0.05 : 0));
    const ref = timeline ? referenceTitleFor(timeline, c.ref, k) : undefined;
    const styled = ref ? titleStyleFrom(ref, colour) : { look, color: colour };
    // Behind the speaker only when the source could be cut out.
    if (!subjectMatte && 'behind' in styled) delete styled.behind;
    // Typewriter titles need time to type and be read.
    const length = styled.animation === 'typewriter' ? 2.2 : TITLE_SEC;
    const until = r3(Math.min(at + length, total - 0.05));
    if (until - at < 0.8 || text.some((o) => at < o.until && o.at < until)) continue;
    overlays.push({
      type: 'title',
      at,
      until,
      text: c.text.toUpperCase().slice(0, 14),
      ...(c.accent ? { accent: c.accent.toUpperCase().slice(0, 14) } : {}),
      ...styled,
    });
    covered.add(c.id);
    k++;
  }
  for (const st of stickers) {
    const t = cueAt(st.id);
    if (t === null) continue;
    const at = r3(t);
    const until = r3(Math.min(at + 2.4, total - 0.05));
    const busy = overlays.some((o) => o.type === 'sticker' && at < o.until && o.at < until);
    if (until - at < 0.8 || busy) continue;
    const ref = timeline && st.ref !== undefined ? timeline.events[st.ref] : undefined;
    overlays.push({ type: 'sticker', at, until, assetId: st.assetId, ...stickerStyleFrom(ref) });
  }
  if (timeline) {
    for (const [a, b] of particleWindows(timeline, total))
      overlays.push({
        type: 'particles',
        at: r3(a),
        until: r3(b),
        color: particleColour(timeline),
      });
    // The follow card closes the Reel, as in the reference.
    if (handle && hasFollowCard(timeline) && total > 6) {
      const at = r3(Math.max(0, total - 3.2));
      const until = r3(total - 0.05);
      const clash = overlays.findIndex(
        (o) => o.type !== 'particles' && o.until > at - 0.05 && o.at < until,
      );
      if (clash >= 0) overlays.splice(clash, 1);
      overlays.push({ type: 'follow', at, until, handle });
    }
  }
  overlays.sort((a, b) => a.at - b.at);

  // Background replacements, in order, each until the next one starts.
  const backgrounds: NonNullable<EditPlan['backgrounds']> = [];
  if (timeline) {
    const placed = backdrops
      .map((b) => ({ ...b, at: b.id !== undefined ? cueAt(b.id) : (b.share ?? 0) * total }))
      .filter((b): b is typeof b & { at: number } => b.at !== null)
      .sort((a, b) => a.at - b.at);
    placed.forEach((b, k) => {
      const ref = b.ref !== undefined ? timeline.events[b.ref] : undefined;
      const { length, motion } = backgroundStyleFrom(timeline, ref, total);
      const prev = backgrounds.at(-1);
      const at = r3(Math.max(b.at, prev ? prev.until : 0));
      const next = placed[k + 1]?.at ?? total;
      const until = r3(Math.min(at + length, next, total - 0.05));
      if (until - at >= 1.5) backgrounds.push({ at, until, assetId: b.assetId, motion });
    });
  }
  // B-roll cutaways: as long as the reference's (1.2-3 s), never two at once, never over the hook.
  const broll: NonNullable<EditPlan['broll']> = [];
  if (timeline) {
    const placed = cutaways
      .map((b) => ({ ...b, at: cueAt(b.id) }))
      .filter((b): b is typeof b & { at: number } => b.at !== null && b.at >= 1.5)
      .sort((a, b) => a.at - b.at);
    for (const b of placed) {
      const ref = b.ref !== undefined ? timeline.events[b.ref] : undefined;
      const length = Math.min(3, Math.max(1.2, ref ? ref.until - ref.at : 2));
      const at = r3(b.at);
      const until = r3(Math.min(at + length, total - 0.05));
      const prev = broll.at(-1);
      if (until - at < 0.8 || (prev && at < prev.until + 1)) continue;
      broll.push({
        at,
        until,
        assetId: b.assetId,
        motion: backgroundStyleFrom(timeline, ref, total).motion,
      });
    }
    // Stickers do not float over a cutaway.
    for (let i = overlays.length - 1; i >= 0; i--) {
      const o = overlays[i];
      if (o?.type === 'sticker' && broll.some((b) => o.at < b.until && b.at < o.until))
        overlays.splice(i, 1);
    }
  }
  // Running captions only when the reference has them; otherwise the titles carry the text.
  const dropCaptions = timeline !== null && !hasRunningCaptions(timeline);

  // Titles replace the captions while they are on screen: cues inside a title window go, cues
  // that straddle one are trimmed to the part outside it.
  // Text and cards replace the captions while on screen; stickers and sparks sit alongside.
  const onScreen = overlays.filter((o) => o.type !== 'particles' && o.type !== 'sticker');
  const segments = plan.segments.map((s, i) => {
    if (dropCaptions && s.caption) {
      const rest = { ...s };
      delete rest.caption;
      return rest;
    }
    if (!s.caption?.cues) return s;
    const start = starts[i] ?? 0;
    const cues = s.caption.cues.flatMap((c, k) => {
      if (covered.has(`${i}.${k}`)) return [];
      let at = c.at;
      let until = c.until;
      for (const o of onScreen) {
        const oa = o.at - start - 0.05;
        const ou = o.until - start + 0.05;
        if (ou <= at || oa >= until) continue;
        if (oa <= at) at = ou;
        else until = oa;
      }
      if (until - at < 0.25) return [];
      const words = c.words?.filter((w) => w.at >= at - 0.01 && w.at < until);
      return [
        {
          at: r3(at),
          until: r3(until),
          lines: c.lines,
          ...(c.highlight ? { highlight: c.highlight } : {}),
          // Word highlights only when every word is still on screen.
          ...(words && c.words && words.length === c.words.length ? { words } : {}),
        },
      ];
    });
    const [first] = cues;
    if (!first) {
      const rest = { ...s };
      delete rest.caption;
      return rest;
    }
    return { ...s, caption: { ...s.caption, lines: first.lines, cues } };
  });

  // Sound design.
  const sfx: Sfx[] = [];
  for (const b of [...backgrounds, ...broll]) sfx.push({ at: b.at, kind: 'whoosh', gainDb: -12 });
  for (const o of overlays)
    if (o.type === 'sticker')
      sfx.push({ at: o.at, kind: o.animation === 'drop' ? 'whoosh' : 'pop', gainDb: -10 });
  onScreen.forEach((o, k) => {
    if (o.type === 'stamp') sfx.push({ at: o.at + 0.2, kind: 'boom', gainDb: -6 });
    else if (o.type === 'follow') {
      sfx.push({ at: o.at, kind: 'whoosh', gainDb: -12 });
      sfx.push({ at: o.at + (o.until - o.at) * 0.45, kind: 'click', gainDb: -8 });
    } else if (o.type === 'title' && o.animation === 'typewriter')
      sfx.push({ at: o.at, kind: 'typing', gainDb: -14 });
    else sfx.push({ at: o.at, kind: k === 0 && o.at < 4 ? 'boom' : 'pop', gainDb: -8 });
  });
  plan.segments.forEach((s, i) => {
    const start = starts[i] ?? 0;
    if (s.transitionOut && s.transitionOut.type !== 'cut' && starts[i + 1] !== undefined)
      sfx.push({ at: Math.max(0, (starts[i + 1] ?? 0) - 0.1), kind: 'whoosh', gainDb: -12 });
    for (const e of s.effects ?? []) {
      if (e.type === 'punchZoom' || e.type === 'shake')
        sfx.push({ at: Math.max(0, start + e.at - 0.15), kind: 'whoosh', gainDb: -14 });
    }
  });
  const cta = content.beats.find((b) => b.beat === 'cta');
  if (cta) {
    const i = plan.segments.findIndex((s) => s.in <= cta.s + 0.05 && s.out > cta.s);
    const seg = plan.segments[i];
    if (seg)
      sfx.push({ at: (starts[i] ?? 0) + (cta.s - seg.in) / seg.speed, kind: 'ding', gainDb: -12 });
  }
  // At most one effect per 0.4 s; titles' hits win over whooshes and dings.
  const rank = { boom: 0, pop: 0, typing: 0, click: 0, riser: 1, ding: 1, whoosh: 2 } as const;
  const spaced: Sfx[] = [];
  for (const x of [...sfx].sort((a, b) => rank[a.kind] - rank[b.kind] || a.at - b.at)) {
    if (x.at < total - 0.2 && spaced.every((y) => Math.abs(x.at - y.at) >= 0.4))
      spaced.push({ ...x, at: r3(x.at) });
  }
  spaced.sort((a, b) => a.at - b.at);

  return EditPlan.parse({
    ...plan,
    segments,
    ...(overlays.length ? { overlays } : {}),
    ...(backgrounds.length ? { backgrounds } : {}),
    ...(broll.length ? { broll } : {}),
    ...(spaced.length ? { sfx: spaced } : {}),
  });
}
