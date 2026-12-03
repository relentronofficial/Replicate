import { z } from 'zod';
import { EffectType, HexColor, Seconds, StorageUri, TransitionType, Unit } from './common.js';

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
    /**
     * When each word starts (seconds from the segment's start in the output), in reading order,
     * for word-by-word highlighting. Optional; measured word times only.
     */
    words: z
      .array(z.strictObject({ w: z.string().min(1), at: Seconds }))
      .max(40)
      .optional(),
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
    /** Where in the track the Reel's music starts, in seconds (0 when absent). */
    startSec: z.number().nonnegative().optional(),
  })
  .meta({ id: 'PlanMusic' });

export const Brand = z
  .strictObject({
    logo: StorageUri.nullable(),
    cta: z.string().min(1).nullable(),
  })
  .meta({ id: 'Brand' });

/** Looks of the animated keyword titles (motion graphics rendered with Remotion). */
export const TitleLook = z.enum(['glow', 'gradient', 'box']);
export type TitleLook = z.infer<typeof TitleLook>;

/**
 * A big animated keyword title over the video (e.g. "LEADS"), shown from `at` to `until`
 * seconds of the output. It replaces the captions while it is on screen.
 */
export const TitleOverlay = z
  .strictObject({
    type: z.literal('title'),
    at: Seconds,
    until: Seconds,
    text: z.string().min(1).max(24),
    /** Optional second line in the accent colour (e.g. "CUSTOMER" / "DATA"). */
    accent: z.string().min(1).max(24).optional(),
    look: TitleLook,
    color: HexColor,
    /** How it enters and leaves, from the reference: spring pop, typewriter with cursor, glow flicker. */
    animation: z.enum(['spring', 'typewriter', 'flicker']).optional(),
    /** Where it sits; default lower middle (over the chest, clear of the face). */
    position: z.enum(['upper', 'center', 'lower', 'bottom']).optional(),
    /** Colour of the accent line when it differs from `color`. */
    accentColor: HexColor.optional(),
    /** Drawn behind the speaker (cut out by the subject matte), as in text-behind-subject edits. */
    behind: z.boolean().optional(),
  })
  .meta({ id: 'TitleOverlay' });

/** A rubber stamp that slams onto the frame (e.g. "DISCLAIMER"), with a shake. */
export const StampOverlay = z
  .strictObject({
    type: z.literal('stamp'),
    at: Seconds,
    until: Seconds,
    text: z.string().min(1).max(24),
    color: HexColor,
  })
  .meta({ id: 'StampOverlay' });

/** Sparks and embers drifting over the frame. */
export const ParticlesOverlay = z
  .strictObject({
    type: z.literal('particles'),
    at: Seconds,
    until: Seconds,
    color: HexColor,
  })
  .meta({ id: 'ParticlesOverlay' });

/** Instagram follow card: avatar, handle, then the Follow button is tapped and turns to Following. */
export const FollowOverlay = z
  .strictObject({
    type: z.literal('follow'),
    at: Seconds,
    until: Seconds,
    /** Instagram handle without the @. */
    handle: z.string().regex(/^[A-Za-z0-9._]{1,30}$/),
  })
  .meta({ id: 'FollowOverlay' });

/** A generated sticker or 3D illustration (engine 4), keyed out, popping in over the video. */
export const StickerOverlay = z
  .strictObject({
    type: z.literal('sticker'),
    at: Seconds,
    until: Seconds,
    /** Id of a generated image in the plan job's assets. */
    assetId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    position: z.enum(['upper', 'center', 'lower', 'left', 'right']),
    /** Share of the frame width it covers. */
    size: z.number().min(0.15).max(0.9),
    animation: z.enum(['pop', 'drop', 'float']),
  })
  .meta({ id: 'StickerOverlay' });

export const Overlay = z
  .discriminatedUnion('type', [
    TitleOverlay,
    StampOverlay,
    ParticlesOverlay,
    FollowOverlay,
    StickerOverlay,
  ])
  .meta({ id: 'Overlay' });
export type Overlay = z.infer<typeof Overlay>;

/**
 * Background replacement (engine 3): from `at` to `until` seconds of the output the speaker is cut
 * out of the source (subject matte) and placed over a generated background image.
 */
export const BackgroundSwap = z
  .strictObject({
    at: Seconds,
    until: Seconds,
    /** Id of a generated 9:16 image in the plan job's assets. */
    assetId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    /** Camera move over the background: none, a slow push in, or a sideways drift. */
    motion: z.enum(['still', 'push', 'drift']),
    /** True when the asset also has a generated moving clip (image-to-video) to play instead. */
    animated: z.boolean().optional(),
  })
  .meta({ id: 'BackgroundSwap' });
export type BackgroundSwap = z.infer<typeof BackgroundSwap>;

/**
 * B-roll cutaway: from `at` to `until` seconds of the output a generated full-frame image covers
 * the speaker while their voice carries on.
 */
export const BrollCut = z
  .strictObject({
    at: Seconds,
    until: Seconds,
    /** Id of a generated 9:16 image in the plan job's assets. */
    assetId: z.string().regex(/^[a-z0-9-]{1,40}$/),
    motion: z.enum(['still', 'push', 'drift']),
    /** True when the asset also has a generated moving clip (image-to-video) to play instead. */
    animated: z.boolean().optional(),
  })
  .meta({ id: 'BrollCut' });
export type BrollCut = z.infer<typeof BrollCut>;

/** Sound effects, synthesised by the renderer (no third-party audio). */
export const SfxKind = z.enum(['whoosh', 'pop', 'ding', 'riser', 'boom', 'click', 'typing']);
export type SfxKind = z.infer<typeof SfxKind>;

export const SfxCue = z
  .strictObject({
    /** Output time in seconds. */
    at: Seconds,
    kind: SfxKind,
    gainDb: z.number().min(-40).max(0),
  })
  .meta({ id: 'SfxCue' });

export const EditPlan = z
  .strictObject({
    version: z.literal(1),
    output: Output,
    segments: z.array(Segment).min(1),
    color: PlanColor.optional(),
    music: PlanMusic.optional(),
    brand: Brand.optional(),
    overlays: z.array(Overlay).max(60).optional(),
    backgrounds: z.array(BackgroundSwap).max(6).optional(),
    broll: z.array(BrollCut).max(8).optional(),
    sfx: z.array(SfxCue).max(120).optional(),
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

/** Where each segment starts in the output, in seconds (after crossfade overlaps). */
export function segmentStarts(plan: EditPlan): number[] {
  const starts: number[] = [];
  let t = 0;
  plan.segments.forEach((s, i) => {
    starts.push(t);
    t += segmentFrames(s) / OUTPUT_FPS - overlapSec(plan, i);
  });
  return starts;
}

/** Length of the rendered Reel, in seconds. */
export function planDurationSec(plan: EditPlan): number {
  const frames = plan.segments.reduce((sum, s) => sum + segmentFrames(s), 0);
  const overlaps = plan.segments.reduce((sum, _, i) => sum + overlapSec(plan, i), 0);
  return frames / OUTPUT_FPS - overlaps;
}
