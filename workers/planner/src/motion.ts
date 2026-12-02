import type { TitleChoice } from '@replicut/ai';
import {
  EditPlan,
  planDurationSec,
  segmentStarts,
  type ContentDNA,
  type StyleDNA,
  type TitleLook,
} from '@replicut/schemas';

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
export function ruleTitles(plan: EditPlan, keyPhrases: string[]): TitleChoice[] {
  const keys = new Set(keyPhrases.flatMap((p) => p.toLowerCase().split(/\s+/)));
  const starts = segmentStarts(plan);
  const wanted = titleCountFor(planDurationSec(plan));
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
): EditPlan {
  const starts = segmentStarts(plan);
  const total = planDurationSec(plan);
  const colour = titleColour(style);
  const look = titleLook(style);
  const overlays: Overlay[] = [];
  const covered = new Set<string>();
  const sorted = choices
    .map((c) => {
      const [seg, cue] = c.id.split('.').map(Number) as [number, number];
      const q = plan.segments[seg]?.caption?.cues?.[cue];
      return q ? { ...c, at: (starts[seg] ?? 0) + q.at } : null;
    })
    .filter((c) => c !== null)
    .sort((a, b) => a.at - b.at);
  for (const c of sorted) {
    const prev = overlays.at(-1);
    if (prev && c.at < prev.until + MIN_GAP_SEC - TITLE_SEC) continue;
    const at = r3(Math.max(c.at, prev ? prev.until + 0.05 : 0));
    const until = r3(Math.min(at + TITLE_SEC, total - 0.05));
    if (until - at < 0.8) continue;
    overlays.push({
      type: 'title',
      at,
      until,
      text: c.text.toUpperCase().slice(0, 14),
      ...(c.accent ? { accent: c.accent.toUpperCase().slice(0, 14) } : {}),
      look,
      color: colour,
    });
    covered.add(c.id);
  }

  // Titles replace the captions while they are on screen: cues inside a title window go, cues
  // that straddle one are trimmed to the part outside it.
  const segments = plan.segments.map((s, i) => {
    if (!s.caption?.cues) return s;
    const start = starts[i] ?? 0;
    const cues = s.caption.cues.flatMap((c, k) => {
      if (covered.has(`${i}.${k}`)) return [];
      let at = c.at;
      let until = c.until;
      for (const o of overlays) {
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
  overlays.forEach((o, k) =>
    sfx.push({ at: o.at, kind: k === 0 && o.at < 4 ? 'boom' : 'pop', gainDb: -8 }),
  );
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
  const rank = { boom: 0, pop: 0, riser: 1, ding: 1, whoosh: 2 } as const;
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
    ...(spaced.length ? { sfx: spaced } : {}),
  });
}
