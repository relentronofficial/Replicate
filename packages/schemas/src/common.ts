import { z } from 'zod';

/** A value normalised to the closed range 0–1 (intensities, shares, confidences, look parameters). */
export const Unit = z.number().min(0).max(1);

/** A time in seconds from the start of a media file. */
export const Seconds = z.number().nonnegative();

/** `#rrggbb` colour. */
export const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected a #rrggbb colour');

/** Path to an object in storage (`gs://bucket/path`; fake-gcs-server locally). */
export const StorageUri = z.string().regex(/^gs:\/\/.+/, 'expected a gs:// storage URI');

/** Story beats of the semantic timeline (PRD AN-3). */
export const StoryBeat = z
  .enum(['hook', 'problem', 'explanation', 'example', 'solution', 'cta'])
  .meta({ id: 'StoryBeat' });
export type StoryBeat = z.infer<typeof StoryBeat>;

/**
 * Effect library registry (PRD RN-5). The renderer and the plan validator both read this list,
 * so a plan can only name effects the renderer implements.
 */
export const EFFECT_TYPES = [
  'punchZoom',
  'shake',
  'motionBlur',
  'flash',
  'zoomIn',
  'zoomOut',
] as const;
export const EffectType = z.enum(EFFECT_TYPES).meta({ id: 'EffectType' });
export type EffectType = z.infer<typeof EffectType>;

/** Transition library registry (PRD RN-5). */
export const TRANSITION_TYPES = ['cut', 'whip', 'zoom', 'flash', 'matchCut', 'fade'] as const;
export const TransitionType = z.enum(TRANSITION_TYPES).meta({ id: 'TransitionType' });
export type TransitionType = z.infer<typeof TransitionType>;

export const Energy = z.enum(['low', 'medium', 'high']).meta({ id: 'Energy' });
export type Energy = z.infer<typeof Energy>;

/** Refinement for objects with `s`/`e` seconds: the end must not be before the start. */
export const endNotBeforeStart: [
  (r: { s: number; e: number }) => boolean,
  { message: string; path: PropertyKey[] },
] = [(r) => r.e >= r.s, { message: 'end (e) must not be before start (s)', path: ['e'] }];
