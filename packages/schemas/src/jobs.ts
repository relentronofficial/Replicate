import { z } from 'zod';
import { ContentDNA } from './content-dna.js';
import { HexColor } from './common.js';
import { EditPlan } from './edit-plan.js';
import { ReferenceTimeline } from './reference-timeline.js';
import { StyleDNA } from './style-dna.js';

/**
 * Job inputs and results (dispatcher ↔ workers). The dispatcher prepares inputs from the database
 * and storage and saves results; workers never touch the database.
 */

/** A frame sampled for the vision model: JPEG, ≤512 px long side (PRD 7.7). */
export const SampledFrame = z
  .object({ t: z.number().nonnegative(), jpegBase64: z.string().min(1) })
  .meta({ id: 'SampledFrame' });
export type SampledFrame = z.infer<typeof SampledFrame>;

export const AnalyzeRefInput = z.object({ mediaUrl: z.url() }).meta({ title: 'AnalyzeRefInput' });
export type AnalyzeRefInput = z.infer<typeof AnalyzeRefInput>;

export const AnalyzeRefResult = z
  .object({
    /** Measured StyleDNA; judgement fields are "unknown" until the planner's vision pass. */
    styleDna: StyleDNA,
    /** ≤24 frames for the vision model (PRD 7.7). */
    frames: z.array(SampledFrame).max(24),
    /** .cube LUT reproducing the measured look, or null without a visual measurement. */
    lutCube: z.string().nullable(),
  })
  .meta({ title: 'AnalyzeRefResult' });
export type AnalyzeRefResult = z.infer<typeof AnalyzeRefResult>;

export const AnalyzeSrcInput = z.object({ mediaUrl: z.url() }).meta({ title: 'AnalyzeSrcInput' });
export type AnalyzeSrcInput = z.infer<typeof AnalyzeSrcInput>;

export const AnalyzeSrcResult = z
  .object({
    /** ContentDNA without story beats or key phrases (the planner adds them). */
    contentDna: ContentDNA,
    /** ≤12 frames for the vision model (PRD 7.7). */
    frames: z.array(SampledFrame).max(12),
    /**
     * Subject matte (engine 3): greyscale H.264 MP4 at 15 fps, white where the person is, aligned
     * with the source's timeline; null when no person is on screen often enough.
     */
    matteMp4Base64: z.string().nullable().default(null),
  })
  .meta({ title: 'AnalyzeSrcResult' });
export type AnalyzeSrcResult = z.infer<typeof AnalyzeSrcResult>;

/** `video`: models that watch a whole video with its audio (reference decomposition). */
/** `image`: models that draw stickers, illustrations and backgrounds (engine 4). */
export const AiRole = z.enum(['vision', 'reasoning', 'fast', 'judge', 'video', 'image']);
export type AiRole = z.infer<typeof AiRole>;

export const ModelRoute = z.object({
  role: AiRole,
  priority: z.number().int(),
  modelId: z.string().min(1),
});
export type ModelRoute = z.infer<typeof ModelRoute>;

/** One model call, logged to `ai_calls` by the dispatcher (PRD 7.3). */
export const AiCallLog = z.object({
  role: AiRole,
  modelId: z.string(),
  promptRef: z.string(),
  tokensIn: z.number().int().nonnegative().nullable(),
  tokensOut: z.number().int().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  latencyMs: z.number().int().nonnegative(),
  ok: z.boolean(),
  error: z.string().nullable(),
});
export type AiCallLog = z.infer<typeof AiCallLog>;

export const CaptionScript = z.enum(['latn', 'taml', 'mixed']);

export const PlanInput = z.object({
  styleDna: StyleDNA,
  contentDna: ContentDNA,
  /** Internal URLs of the sampled reference and source frames. */
  referenceFrameUrls: z.array(z.url()).max(24),
  sourceFrameUrls: z.array(z.url()).max(12),
  models: z.array(ModelRoute),
  captionScript: CaptionScript,
  /** False when this StyleDNA's judgement fields were already filled (cache hit). */
  judgeStyle: z.boolean(),
  /** Internal URL of the reference file, when its timeline still has to be decomposed. */
  referenceVideoUrl: z.url().nullable().default(null),
  /** The reference's edit timeline from an earlier decomposition (cached per fingerprint). */
  referenceTimeline: ReferenceTimeline.nullable().default(null),
  /** Instagram handle for a follow card, without the @. */
  instagramHandle: z.string().nullable().default(null),
  /** True when source analysis produced a subject matte, so backgrounds can be replaced. */
  subjectMatte: z.boolean().default(false),
});
export type PlanInput = z.infer<typeof PlanInput>;

export const PlanResult = z.object({
  editPlan: EditPlan,
  /** StyleDNA with judgement fields filled when `judgeStyle` was true. */
  styleDna: StyleDNA,
  /** ContentDNA with story beats and key phrases. */
  contentDna: ContentDNA,
  /** The reference's edit timeline: new when it was decomposed in this job, else the cached one. */
  referenceTimeline: ReferenceTimeline.nullable().default(null),
  /**
   * Images generated for this plan (stickers, backgrounds, B-roll), PNG, referenced by assetId,
   * with the moving clip made from the image (MP4) when it was animated.
   */
  assets: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]{1,40}$/),
        pngBase64: z.string().min(1),
        mp4Base64: z.string().nullable().default(null),
      }),
    )
    .max(8)
    .default([]),
  aiCalls: z.array(AiCallLog),
});
export type PlanResult = z.infer<typeof PlanResult>;

/** How the renderer draws captions, resolved from the reference's StyleDNA (or a default). */
export const CaptionStyle = z.object({
  preset: z.enum(['kinetic-bold', 'clean', 'boxed', 'subtle']),
  case: z.enum(['upper', 'lower', 'sentence', 'title']),
  position: z.enum(['lower', 'center', 'upper']),
  highlightColor: HexColor,
  animation: z.enum(['pop', 'fade', 'slide', 'none']),
});
export type CaptionStyle = z.infer<typeof CaptionStyle>;

export const RenderInput = z.object({
  sourceUrl: z.url(),
  editPlan: EditPlan,
  /** Face track of the source for face-aware cropping. */
  faceTrack: z.array(
    z.object({ t: z.number(), x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  ),
  lutUrl: z.url().nullable(),
  musicUrl: z.url().nullable(),
  /** Generated images by asset id (stickers, backgrounds), internal URLs. */
  assetUrls: z.record(z.string(), z.url()).default({}),
  /** Subject matte of the source (engine 3), when the plan replaces backgrounds. */
  matteUrl: z.url().nullable().default(null),
  /** Internal URLs of the moving clips of animated backgrounds and B-roll, by asset id. */
  clipUrls: z.record(z.string(), z.url()).default({}),
  /** Caption look for segments whose caption style is "ref"; null renders no captions. */
  captionStyle: CaptionStyle.nullable(),
  /** Resumable upload session for the finished MP4. */
  outputUploadUrl: z.url(),
});
export type RenderInput = z.infer<typeof RenderInput>;

export const RenderResult = z.object({
  bytes: z.number().int().positive(),
  durationSec: z.number().positive(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number().positive(),
});
export type RenderResult = z.infer<typeof RenderResult>;
