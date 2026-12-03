import { z } from 'zod';
import { HexColor, Seconds } from './common.js';

/**
 * Reference decomposition (engine 1): every edit event a video model sees in the whole reference,
 * layer by layer, with what triggered it. Times are snapped to measured cuts and sound onsets by
 * code. Descriptions say what to recreate, never the reference's own footage (PRD 7.8).
 */

/** Edit techniques the decomposition can name; the technique library maps each to a template. */
export const TECHNIQUES = [
  // Background and subject
  'backgroundReplace',
  'subjectCutout',
  'textBehindSubject',
  // Text
  'typewriterTitle',
  'glowTitle',
  'kineticTitle',
  'caption',
  'lowerThird',
  // Graphics
  'sticker',
  'illustration3d',
  'iconPop',
  'stamp',
  'emoji',
  'arrowOrShape',
  'progressBar',
  'ctaFollow',
  'particles',
  'lightLeak',
  'fullscreenGraphic',
  // Inserted footage
  'screenRecording',
  'floatingCard',
  'deviceMockup',
  'brollImage',
  'brollVideo',
  'splitScreen',
  // Camera
  'zoomIn',
  'zoomOut',
  'punchZoom',
  'pan',
  'shake',
  // Transitions
  'cut',
  'jumpCut',
  'crossfade',
  'whip',
  'zoomTransition',
  'glitch',
  'flash',
  'maskReveal',
  // Look and sound
  'colorShift',
  'sfx',
  'musicChange',
  'other',
] as const;
export const Technique = z.enum(TECHNIQUES).meta({ id: 'Technique' });
export type Technique = z.infer<typeof Technique>;

export const ScreenPosition = z
  .enum(['top', 'upper', 'center', 'lower', 'bottom', 'full', 'aroundHead', 'behindSubject'])
  .meta({ id: 'ScreenPosition' });
export type ScreenPosition = z.infer<typeof ScreenPosition>;

export const EditLayer = z
  .enum([
    'background',
    'subject',
    'text',
    'graphic',
    'insert',
    'camera',
    'transition',
    'look',
    'audio',
  ])
  .meta({ id: 'EditLayer' });
export type EditLayer = z.infer<typeof EditLayer>;

export const EditEvent = z
  .object({
    at: Seconds,
    until: Seconds,
    layer: EditLayer,
    technique: Technique,
    /** What happens on screen, enough for an editor to recreate it (≤240 chars). */
    description: z.string().min(1).max(400),
    /** On-screen text, if any. */
    text: z.string().max(60).nullable(),
    position: ScreenPosition.nullable(),
    /** Entrance, motion and exit, e.g. "types on letter by letter with a cursor, flickers out". */
    animation: z.string().max(120).nullable(),
    colors: z.array(HexColor).max(4),
    /** Typeface traits, e.g. "condensed bold sans, italic". */
    font: z.string().max(60).nullable(),
    /** The spoken idea or moment that triggered it, e.g. "says 'leads'", "hook", "call to action". */
    trigger: z.string().max(80).nullable(),
    /** For generated assets: what the image or background should depict, generically. */
    assetPrompt: z.string().max(240).nullable(),
    /** True when it shows footage only the creator has (their product screens, their place). */
    needsUserFootage: z.boolean(),
  })
  .meta({ id: 'EditEvent' });
export type EditEvent = z.infer<typeof EditEvent>;

export const ReferenceTimeline = z
  .object({
    /** One paragraph: the format, pacing and what makes this edit feel the way it does. */
    summary: z.string().min(1).max(1500),
    events: z.array(EditEvent).max(250),
  })
  .meta({ id: 'ReferenceTimeline' });
export type ReferenceTimeline = z.infer<typeof ReferenceTimeline>;

/** How often each technique appears, most used first. Computed by code for display and the director. */
export function techniqueCounts(t: ReferenceTimeline): { technique: Technique; count: number }[] {
  const counts = new Map<Technique, number>();
  for (const e of t.events) counts.set(e.technique, (counts.get(e.technique) ?? 0) + 1);
  return [...counts.entries()]
    .map(([technique, count]) => ({ technique, count }))
    .sort((a, b) => b.count - a.count || a.technique.localeCompare(b.technique));
}

/**
 * Checks a model's timeline against the reference: times inside the video, until after at, and
 * events sorted. Returns problems as messages for the model's retry.
 */
export function validateTimeline(t: ReferenceTimeline, durationSec: number): string[] {
  const errors: string[] = [];
  t.events.forEach((e, i) => {
    if (e.until <= e.at) errors.push(`events[${i}]: until must be after at`);
    if (e.at > durationSec + 0.5)
      errors.push(`events[${i}]: at ${e.at} is after the end (${durationSec.toFixed(1)} s)`);
    const prev = t.events[i - 1];
    if (prev && e.at < prev.at - 0.01) errors.push(`events[${i}]: events must be sorted by at`);
  });
  if (t.events.length === 0) errors.push('no events: list every edit you see');
  return errors;
}

/** Clamps event times into the video and snaps starts within 0.25 s of a measured cut onto it. */
export function snapTimeline(
  t: ReferenceTimeline,
  durationSec: number,
  cuts: number[],
): ReferenceTimeline {
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const snap = (x: number) => {
    let best = x;
    let dist = 0.25;
    for (const c of cuts) {
      if (Math.abs(c - x) <= dist) {
        best = c;
        dist = Math.abs(c - x);
      }
    }
    return best;
  };
  return {
    ...t,
    events: t.events
      .map((e) => {
        const at = r3(Math.min(Math.max(0, snap(e.at)), durationSec));
        const until = r3(Math.min(Math.max(at + 0.04, e.until), durationSec));
        return { ...e, at, until };
      })
      .sort((a, b) => a.at - b.at),
  };
}
