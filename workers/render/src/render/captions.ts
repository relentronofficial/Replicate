import type { CaptionStyle, EditPlan } from '@replicut/schemas';

/** Instagram UI zones that captions must never enter (PRD 7.4). */
export const SAFE_TOP = 220;
export const SAFE_BOTTOM = 380;
export const FRAME = { w: 1080, h: 1920 } as const;
/** Extra breathing room inside the safe area. */
const GAP = 60;
const SIDE_MARGIN = 80;

interface Preset {
  font: string;
  size: number;
  bold: boolean;
  outline: number;
  /** Opaque box behind the text (ASS BorderStyle 3). */
  box: boolean;
}

/** Caption looks. Tamil glyphs fall back to Noto Sans Tamil in every preset. */
export const PRESETS: Record<CaptionStyle['preset'], Preset> = {
  // Sized like pro short-form captions: readable on a phone at arm's length.
  'kinetic-bold': { font: 'Anton', size: 132, bold: false, outline: 7, box: false },
  clean: { font: 'Montserrat', size: 84, bold: true, outline: 5, box: false },
  boxed: { font: 'Poppins', size: 72, bold: true, outline: 18, box: true },
  subtle: { font: 'Poppins', size: 54, bold: false, outline: 3, box: false },
};

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  preset: 'clean',
  case: 'sentence',
  position: 'lower',
  highlightColor: '#f4c542',
  animation: 'pop',
};

export interface Box {
  top: number;
  bottom: number;
}

/**
 * Vertical layout of a caption block: lower captions grow upward from above the bottom zone,
 * upper captions grow downward from below the top zone, centred ones are clamped into the safe
 * area. The font shrinks when the lines would not fit.
 */
export function layout(
  lineCount: number,
  style: CaptionStyle,
): { box: Box; size: number; anchor: 2 | 5 | 8; y: number } {
  const preset = PRESETS[style.preset];
  const room = FRAME.h - SAFE_TOP - SAFE_BOTTOM - 2 * GAP;
  const lineHeight = (size: number) =>
    size * 1.25 + (preset.box ? preset.outline * 2 : preset.outline);
  let size = preset.size;
  while (size > 24 && lineCount * lineHeight(size) > room) size -= 4;
  const height = lineCount * lineHeight(size);
  if (style.position === 'lower') {
    const bottom = FRAME.h - SAFE_BOTTOM - GAP;
    return { box: { top: bottom - height, bottom }, size, anchor: 2, y: bottom };
  }
  if (style.position === 'upper') {
    const top = SAFE_TOP + GAP;
    return { box: { top, bottom: top + height }, size, anchor: 8, y: top };
  }
  const mid = Math.min(
    Math.max(FRAME.h / 2, SAFE_TOP + GAP + height / 2),
    FRAME.h - SAFE_BOTTOM - GAP - height / 2,
  );
  return {
    box: { top: mid - height / 2, bottom: mid + height / 2 },
    size,
    anchor: 5,
    y: Math.round(mid),
  };
}

/** #rrggbb to ASS &HBBGGRR&. */
export function assColour(hex: string): string {
  const [r, g, b] = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)];
  return `&H${b}${g}${r}&`.toUpperCase();
}

function applyCase(text: string, mode: CaptionStyle['case']): string {
  switch (mode) {
    case 'upper':
      return text.toUpperCase();
    case 'lower':
      return text.toLowerCase();
    case 'title':
      return text.replace(/\p{L}[\p{L}\p{M}']*/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1));
    default:
      return text;
  }
}

const escapeAss = (s: string) => s.replace(/\\/g, '\\\\').replace(/[{}]/g, '');

/** Colours highlighted words (case-insensitive, whole words) in one line. */
function highlight(line: string, words: string[], colour: string): string {
  const keys = new Set(words.map((w) => w.toLowerCase()));
  return line
    .split(/(\s+)/)
    .map((token) =>
      keys.has(token.toLowerCase().replace(/[.,!?]/g, ''))
        ? `{\\c${colour}}${token}{\\c&HFFFFFF&}`
        : token,
    )
    .join('');
}

function animationTags(anim: CaptionStyle['animation']): string {
  switch (anim) {
    case 'pop':
      return '\\fscx70\\fscy70\\t(0,140,\\fscx100\\fscy100)';
    case 'fade':
      return '\\fad(150,120)';
    case 'slide':
      return '\\fad(100,0)';
    default:
      return '';
  }
}

const assTime = (sec: number) => {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

/**
 * ASS subtitles for the plan's segment captions. `starts[i]` is segment i's start in the output.
 * Returns null when no segment has a caption.
 */
export function buildAss(
  plan: EditPlan,
  starts: number[],
  ends: number[],
  style: CaptionStyle,
): string | null {
  const events: string[] = [];
  const event = (
    text: string[],
    words: string[],
    from: number,
    to: number,
    opts: { active?: number; animate?: boolean } = {},
  ) => {
    if (to - from < 0.01) return;
    const colour = assColour(style.highlightColor);
    let token = 0;
    const lines = text.map((l) =>
      escapeAss(applyCase(l, style.case))
        .split(/(\s+)/)
        .map((t) => {
          if (!t.trim()) return t;
          const k = token++;
          if (opts.active !== undefined) {
            // Word-by-word: the spoken word lights up and grows a little.
            return k === opts.active
              ? `{\\c${colour}\\fscx112\\fscy112}${t}{\\c&HFFFFFF&\\fscx100\\fscy100}`
              : t;
          }
          return highlight(t, words, colour);
        })
        .join(''),
    );
    const { size, anchor, y } = layout(lines.length, style);
    const pos = `\\an${anchor}\\pos(${FRAME.w / 2},${y})\\fs${size}`;
    const slide =
      style.animation === 'slide'
        ? `\\move(${FRAME.w / 2},${y + 40},${FRAME.w / 2},${y},0,160)`
        : '';
    const anim = opts.animate === false ? '' : animationTags(style.animation);
    const tags = `{${slide && opts.animate !== false ? `\\an${anchor}\\fs${size}${slide}` : pos}${anim}}`;
    events.push(
      `Dialogue: 0,${assTime(from)},${assTime(to)},Caption,,0,0,0,,${tags}${lines.join('\\N')}`,
    );
  };
  plan.segments.forEach((s, i) => {
    if (!s.caption) return;
    const start = starts[i] ?? 0;
    const end = ends[i] ?? 0;
    if (s.caption.cues?.length) {
      for (const c of s.caption.cues) {
        const from = Math.min(end, start + c.at);
        const to = Math.min(end, start + c.until);
        const tokens = c.lines.join(' ').split(/\s+/).filter(Boolean).length;
        if (c.words && c.words.length === tokens && tokens > 1) {
          // One event per spoken word; only the first animates in.
          c.words.forEach((w, k) => {
            const next = c.words?.[k + 1];
            event(c.lines, [], Math.max(from, start + w.at), next ? start + next.at : to, {
              active: k,
              animate: k === 0,
            });
          });
          // Before the first word starts (cue lead-in), show the line plainly.
          const first = c.words[0];
          if (first && start + first.at > from + 0.01) event(c.lines, [], from, start + first.at);
        } else {
          event(c.lines, c.highlight ?? s.caption.highlight, from, to);
        }
      }
    } else {
      event(s.caption.lines, s.caption.highlight, start, end);
    }
  });
  if (events.length === 0) return null;
  const p = PRESETS[style.preset];
  const back = p.box ? '&H80000000' : '&H64000000';
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${FRAME.w}`,
    `PlayResY: ${FRAME.h}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${p.font},${p.size},&H00FFFFFF,&H00FFFFFF,&H00000000,${back},${p.bold ? -1 : 0},0,0,0,100,100,0,0,${p.box ? 3 : 1},${p.outline},${p.box ? 0 : 2},2,${SIDE_MARGIN},${SIDE_MARGIN},${SAFE_BOTTOM + GAP},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}
