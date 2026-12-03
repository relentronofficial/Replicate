import type { EditEvent, EditPlan, ReferenceTimeline, Technique } from '@replicut/schemas';

/**
 * Edit director, rule side (engine 5): turns the reference's decomposed timeline into the
 * numbers and looks the plan copies. The model picks *where* in the new speech each reference
 * title or stamp belongs; code copies *how* it looked and moved.
 */

type Title = Extract<NonNullable<EditPlan['overlays']>[number], { type: 'title' }>;

const TITLE_TECHNIQUES: ReadonlySet<Technique> = new Set([
  'typewriterTitle',
  'glowTitle',
  'kineticTitle',
  'textBehindSubject',
]);
/** Events the director tells the model about: text and graphics the editor placed. */
const BRIEF_TECHNIQUES: ReadonlySet<Technique> = new Set([
  ...TITLE_TECHNIQUES,
  'stamp',
  'sticker',
  'illustration3d',
  'iconPop',
  'emoji',
  'ctaFollow',
  'lowerThird',
  'fullscreenGraphic',
  'brollImage',
  'screenRecording',
  'floatingCard',
  'deviceMockup',
  'backgroundReplace',
]);

export const isTitleEvent = (e: EditEvent) => TITLE_TECHNIQUES.has(e.technique);

/** Length of the reference, from its last event. */
export const referenceLength = (t: ReferenceTimeline) =>
  Math.max(1, ...t.events.map((e) => e.until));

/** One line per text or graphic event, numbered by its index in the timeline (the model's `ref`). */
export function referenceBrief(t: ReferenceTimeline | null): string {
  if (!t) return '(no reference timeline)';
  const len = referenceLength(t);
  const lines = t.events.flatMap((e, i) =>
    BRIEF_TECHNIQUES.has(e.technique)
      ? [
          `#${i} [${e.at.toFixed(1)}-${e.until.toFixed(1)} s, ${Math.round((e.at / len) * 100)}%] ` +
            `${e.technique}${e.text ? ` "${e.text}"` : ''}` +
            `${e.trigger ? `; trigger: ${e.trigger}` : ''}`,
        ]
      : [],
  );
  return lines.length ? lines.join('\n') : '(the reference has no titles or graphics)';
}

/** As many titles as the reference has per second, at least one, at most one per 3 s. */
export function titleCountFromReference(t: ReferenceTimeline, seconds: number): number {
  const titles = t.events.filter(isTitleEvent).length;
  if (titles === 0) return 0;
  const rate = titles / referenceLength(t);
  return Math.max(1, Math.min(Math.floor(seconds / 3), Math.round(rate * seconds)));
}

/** True when the reference shows running subtitles (not only keyword titles). */
export const hasRunningCaptions = (t: ReferenceTimeline) =>
  t.events.some((e) => e.technique === 'caption');

const POSITIONS: Record<string, Title['position']> = {
  top: 'upper',
  upper: 'upper',
  aroundHead: 'upper',
  center: 'center',
  behindSubject: 'center',
  lower: 'lower',
  bottom: 'bottom',
  full: 'center',
};

/** Lightness of a #rrggbb colour (0-1). */
const lightness = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  return (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
};

/**
 * The look and motion of a title, copied from a reference title event: typewriter titles type
 * on, glow titles flicker; colours from the event (white-ish first colours are the text, the
 * first saturated colour is the glow or accent).
 */
export function titleStyleFrom(
  e: EditEvent,
  fallbackColour: string,
): Pick<Title, 'animation' | 'position' | 'color' | 'accentColor' | 'look' | 'behind'> {
  const animation: Title['animation'] =
    e.technique === 'typewriterTitle'
      ? 'typewriter'
      : e.technique === 'glowTitle' || /flicker|neon/i.test(e.animation ?? '')
        ? 'flicker'
        : /type|letter by letter|cursor/i.test(e.animation ?? '')
          ? 'typewriter'
          : 'spring';
  const vivid = e.colors.filter((c) => lightness(c) < 0.9 && lightness(c) > 0.15);
  const color = vivid[0] ?? fallbackColour;
  const accentColor = vivid[1] ?? vivid[0];
  const behind = e.technique === 'textBehindSubject' || e.position === 'behindSubject';
  // Text behind the speaker sits high, where the head covers part of it.
  const position = behind ? 'upper' : e.position ? POSITIONS[e.position] : undefined;
  const look: Title['look'] = /box|background|banner/i.test(`${e.description} ${e.animation ?? ''}`)
    ? 'box'
    : /gradient/i.test(e.description)
      ? 'gradient'
      : 'glow';
  return {
    animation,
    color,
    look,
    ...(accentColor && accentColor !== color ? { accentColor } : {}),
    ...(position ? { position } : {}),
    ...(behind ? { behind: true } : {}),
  };
}

/**
 * The reference title event for the k-th title: the one the model named, else the reference's
 * titles in turn (so the mix of looks follows the reference).
 */
export function referenceTitleFor(
  t: ReferenceTimeline,
  ref: number | undefined,
  k: number,
): EditEvent | undefined {
  const named = ref === undefined ? undefined : t.events[ref];
  if (named && isTitleEvent(named)) return named;
  const titles = t.events.filter(isTitleEvent);
  return titles.length ? titles[k % titles.length] : undefined;
}

/** Windows (output seconds) for particles at the same share of the video as in the reference. */
export function particleWindows(t: ReferenceTimeline, seconds: number): [number, number][] {
  const len = referenceLength(t);
  return t.events
    .filter((e) => e.technique === 'particles' || e.technique === 'lightLeak')
    .map((e): [number, number] => {
      const at = (e.at / len) * seconds;
      const dur = Math.min(12, Math.max(1.5, ((e.until - e.at) / len) * seconds));
      return [at, Math.min(seconds - 0.05, at + dur)];
    })
    .filter(([a, b]) => b - a >= 1);
}

/** The reference's stamp colour (red by default, like a rubber stamp). */
export function stampColour(t: ReferenceTimeline, ref: number | undefined): string {
  const e = ref === undefined ? undefined : t.events[ref];
  const vivid = (e?.colors ?? []).filter((c) => lightness(c) < 0.85 && lightness(c) > 0.15);
  return vivid[0] ?? '#e0262b';
}

/** True when the reference ends with a follow or subscribe call to action card. */
export const hasFollowCard = (t: ReferenceTimeline) =>
  t.events.some((e) => e.technique === 'ctaFollow');

/** Most frequent colour of particle events, for the sparks. */
export function particleColour(t: ReferenceTimeline): string {
  const e = t.events.find((x) => x.technique === 'particles' && x.colors.length);
  return e?.colors[0] ?? '#ff9a3c';
}

type Sticker = Extract<NonNullable<EditPlan['overlays']>[number], { type: 'sticker' }>;

/** Placement and motion of a sticker, copied from the reference event it recreates. */
export function stickerStyleFrom(
  e: EditEvent | undefined,
): Pick<Sticker, 'position' | 'animation' | 'size'> {
  const text = `${e?.description ?? ''} ${e?.animation ?? ''}`.toLowerCase();
  const position: Sticker['position'] = /\bleft\b/.test(text)
    ? 'left'
    : /\bright\b/.test(text)
      ? 'right'
      : e?.position === 'lower' || e?.position === 'bottom'
        ? 'lower'
        : 'upper';
  const animation: Sticker['animation'] = /drop|fall|slam/.test(text)
    ? 'drop'
    : /float|rise|drift/.test(text)
      ? 'float'
      : 'pop';
  const size = e?.technique === 'illustration3d' ? 0.55 : e?.technique === 'iconPop' ? 0.3 : 0.42;
  return { position, animation, size };
}

/** A one-line art direction for generated stickers, from the reference's summary and colours. */
export function stickerArtStyle(t: ReferenceTimeline | null): string {
  if (!t) return 'modern, vibrant, clean';
  const colours = [
    ...new Set(
      t.events
        .filter((e) => e.technique === 'sticker' || e.technique === 'illustration3d')
        .flatMap((e) => e.colors),
    ),
  ].slice(0, 4);
  return colours.length
    ? `matching a palette of ${colours.join(', ')}; modern, vibrant, clean`
    : 'modern, vibrant, clean';
}

type Background = NonNullable<EditPlan['backgrounds']>[number];

/** The reference's background replacements, in order. */
export const backgroundEvents = (t: ReferenceTimeline | null) =>
  t ? t.events.filter((e) => e.technique === 'backgroundReplace') : [];

/**
 * How long a replaced background stays, at the reference's share of the video (2 s to the end),
 * and how the camera moves over it.
 */
export function backgroundStyleFrom(
  t: ReferenceTimeline,
  e: EditEvent | undefined,
  seconds: number,
): { length: number; motion: Background['motion'] } {
  const share = e ? (e.until - e.at) / referenceLength(t) : 0.25;
  const text = `${e?.description ?? ''} ${e?.animation ?? ''}`.toLowerCase();
  const motion: Background['motion'] = /\b(pan|drift|slide|parallax)/.test(text)
    ? 'drift'
    : /\b(static|still|locked)/.test(text)
      ? 'still'
      : 'push';
  return { length: Math.max(2, share * seconds), motion };
}

/** Art direction for generated backgrounds: the reference's background colours. */
export function backgroundArtStyle(t: ReferenceTimeline | null): string {
  const colours = [...new Set(backgroundEvents(t).flatMap((e) => e.colors))].slice(0, 4);
  return colours.length
    ? `matching a palette of ${colours.join(', ')}; modern, premium, clean`
    : 'modern, premium, clean';
}

/**
 * Scenes for the reference's background replacements when the model named none: the reference's
 * own description of each backdrop, redrawn (never its footage), placed at the same share.
 */
export function fallbackBackgrounds(
  t: ReferenceTimeline | null,
): { share: number; scene: string; ref: number }[] {
  if (!t) return [];
  const len = referenceLength(t);
  return t.events
    .map((e, ref) => ({ e, ref }))
    .filter(({ e }) => e.technique === 'backgroundReplace')
    .slice(0, 3)
    .map(({ e, ref }) => ({
      share: e.at / len,
      scene: `a backdrop like this one: ${e.description}`.slice(0, 200),
      ref,
    }));
}
