import { z } from 'zod';
import { EffectType, Seconds, StorageUri, TransitionType, Unit } from './common.js';

/**
 * EditPlan v1: the machine-executable plan the renderer follows (PRD 7.4).
 *
 * This schema checks shape and per-field ranges. Cross-field rules that need the source duration
 * or layout (bounds, total length 7–90 s, caption safe zone) live in the planner's validator.
 */

/** MVP output format is fixed: 1080×1920, 30 fps (PRD RN-7). */
export const Output = z
  .strictObject({
    w: z.literal(1080),
    h: z.literal(1920),
    fps: z.literal(30),
  })
  .meta({ id: 'Output' });

export const Crop = z
  .strictObject({
    mode: z.enum(['face', 'center']),
    scale: z.number().min(1).max(3),
  })
  .meta({ id: 'Crop' });

/**
 * A timed caption inside a segment: shown from `at` to `until`, seconds from the segment's start
 * in the output. Times come from the measured word times, never from a model.
 */
export const CaptionCue = z
  .strictObject({
    at: Seconds,
    until: Seconds,
    lines: z.array(z.string().min(1)).min(1).max(3),
    highlight: z.array(z.string().min(1)).optional(),
  })
  .meta({ id: 'CaptionCue' });

export const SegmentCaption = z
  .strictObject({
    /** The segment's caption; shown for the whole segment when there are no cues. */
    lines: z.array(z.string().min(1)).min(1).max(3),
    highlight: z.array(z.string().min(1)),
    style: z.string().min(1),
    anim: z.string().min(1),
    /** Word-timed captions, in order, replacing `lines` on screen. */
    cues: z.array(CaptionCue).max(40).optional(),
  })
  .meta({ id: 'SegmentCaption' });

export const SegmentEffect = z
  .strictObject({
    type: EffectType,
    /** Seconds from the start of this segment in the output. */
    at: Seconds,
    intensity: Unit,
  })
  .meta({ id: 'SegmentEffect' });

export const Transition = z
  .strictObject({
    type: TransitionType,
    dur: z.number().positive().max(2),
  })
  .meta({ id: 'Transition' });

export const Segment = z
  .strictObject({
    /**
     * Media the segment reads from. Only the user's source is allowed: the reference's footage and
     * audio must never reach the output (PRD 7.8).
     */
    src: z.literal('source'),
    in: Seconds,
    out: Seconds,
    speed: z.number().min(0.25).max(4),
    crop: Crop,
    caption: SegmentCaption.optional(),
    effects: z.array(SegmentEffect).optional(),
    transitionOut: Transition.optional(),
  })
  .refine((s) => s.out > s.in, { message: 'out must be after in', path: ['out'] })
  .meta({ id: 'Segment' });

export const PlanColor = z
  .strictObject({
    lut3d: StorageUri.optional(),
    strength: Unit,
  })
  .meta({ id: 'PlanColor' });

export const PlanMusic = z
  .strictObject({
    trackId: z.string().min(1),
    gainDb: z.number().max(0),
    duck: z.boolean(),
    beatAlign: z.boolean(),
  })
  .meta({ id: 'PlanMusic' });

export const Brand = z
  .strictObject({
    logo: StorageUri.nullable(),
    cta: z.string().min(1).nullable(),
  })
  .meta({ id: 'Brand' });

export const EditPlan = z
  .strictObject({
    version: z.literal(1),
    output: Output,
    segments: z.array(Segment).min(1),
    color: PlanColor.optional(),
    music: PlanMusic.optional(),
    brand: Brand.optional(),
  })
  .meta({ title: 'EditPlan' });
export type EditPlan = z.infer<typeof EditPlan>;

/** Output frame rate of every plan (PRD RN-7). */
export const OUTPUT_FPS = 30;

/** Transitions that overlap the two segments (a crossfade); `cut` and `matchCut` do not. */
export const OVERLAP_TRANSITIONS: ReadonlySet<string> = new Set(['whip', 'zoom', 'flash', 'fade']);

type PlanSegment = z.infer<typeof Segment>;

/** Output frames a segment produces at 30 fps after its speed change. */
export function segmentFrames(s: PlanSegment): number {
  return Math.max(1, Math.round(((s.out - s.in) / s.speed) * OUTPUT_FPS));
}

/** Seconds a segment's outgoing transition overlaps the next segment (0 for the last one). */
export function overlapSec(plan: EditPlan, i: number): number {
  const t = plan.segments[i]?.transitionOut;
  if (!t || i >= plan.segments.length - 1 || !OVERLAP_TRANSITIONS.has(t.type)) return 0;
  return Math.round(t.dur * OUTPUT_FPS) / OUTPUT_FPS;
}

/** Length of the rendered Reel, in seconds. */
export function planDurationSec(plan: EditPlan): number {
  const frames = plan.segments.reduce((sum, s) => sum + segmentFrames(s), 0);
  const overlaps = plan.segments.reduce((sum, _, i) => sum + overlapSec(plan, i), 0);
  return frames / OUTPUT_FPS - overlaps;
}
