import { z } from 'zod';
import { AiCallLog } from './jobs.js';
import { TechniqueCoverage } from './coverage.js';
import { Technique } from './reference-timeline.js';
import { MusicMatch } from './style-dna.js';

/**
 * Generation pipeline contracts (PRD 5.2, 9.2, 9.3): job types, the progress events streamed to
 * the browser, and the messages between the dispatcher and the workers.
 */

/** Pipeline stages in the order they run. `score` (Style Match) is added after the MVP. */
export const PIPELINE_STAGES = ['analyze_ref', 'analyze_src', 'plan', 'render'] as const;
export const JobType = z.enum([...PIPELINE_STAGES, 'score']);
export type JobType = z.infer<typeof JobType>;

export const GenerationStatus = z.enum([
  'queued',
  'analyzing',
  'planning',
  'rendering',
  'completed',
  'failed',
  'cancelled',
]);
export type GenerationStatus = z.infer<typeof GenerationStatus>;

/** Generation status while a job of each type runs. */
export const PHASE_OF_JOB: Record<JobType, GenerationStatus> = {
  analyze_ref: 'analyzing',
  analyze_src: 'analyzing',
  plan: 'planning',
  render: 'rendering',
  score: 'rendering',
};

/** Share of the overall progress bar each stage covers, as [start, end] percent. */
export const STAGE_PROGRESS: Record<JobType, readonly [number, number]> = {
  analyze_ref: [0, 30],
  analyze_src: [30, 55],
  plan: [55, 70],
  render: [70, 100],
  score: [95, 100],
};

export const Label = z.object({ en: z.string(), 'ta-Latn': z.string() });
export type Label = z.infer<typeof Label>;

/**
 * User-facing step labels, English and Tanglish (PRD 3.2 processing screen). Tanglish copy is a
 * first draft for native-speaker review.
 */
export const STEP_LABELS: Record<string, Label> = {
  queued: { en: 'Waiting to start', 'ta-Latn': 'Start panna wait pannrom' },
  downloading: { en: 'Fetching your video', 'ta-Latn': 'Video-va edukkirom' },
  finding_faces: { en: 'Finding faces', 'ta-Latn': 'Mugangalai kandupidikkirom' },
  measuring_motion: { en: 'Measuring camera motion', 'ta-Latn': 'Camera movement alakkirom' },
  finding_beats_music: { en: 'Finding the music beat', 'ta-Latn': 'Music beat kandupidikkirom' },
  finding_silences: { en: 'Finding pauses', 'ta-Latn': 'Silence-a kandupidikkirom' },
  uploading: { en: 'Saving your Reel', 'ta-Latn': 'Ungal Reel-a save pannrom' },
  sampling_frames: { en: 'Sampling frames', 'ta-Latn': 'Frames edukkirom' },
  detecting_cuts: { en: 'Detecting cuts', 'ta-Latn': 'Cuts kandupidikkirom' },
  measuring_color: { en: 'Measuring colour', 'ta-Latn': 'Colour alakkirom' },
  transcribing: { en: 'Transcribing speech', 'ta-Latn': 'Pechu-va ezhudhurom' },
  finding_beats: { en: 'Finding story beats', 'ta-Latn': 'Story beats kandupidikkirom' },
  mapping_style: {
    en: 'Mapping the style to your video',
    'ta-Latn': 'Style-a ungal video-ku map pannrom',
  },
  writing_plan: { en: 'Writing the edit plan', 'ta-Latn': 'Edit plan ezhudhurom' },
  animating_broll: { en: 'Animating B-roll', 'ta-Latn': 'B-roll-ku animation podrom' },
  choosing_music: { en: 'Choosing the music', 'ta-Latn': 'Music select pannrom' },
  cutting: { en: 'Cutting your video', 'ta-Latn': 'Ungal video-va cut pannrom' },
  encoding: { en: 'Encoding the Reel', 'ta-Latn': 'Reel-a encode pannrom' },
  completed: { en: 'Your Reel is ready', 'ta-Latn': 'Ungal Reel ready!' },
  failed: { en: 'Something went wrong', 'ta-Latn': 'Edho thappu aagiduchu' },
};

/** Every step a worker reports; each needs a label above (checked by a test). */
export const KNOWN_STEPS = [
  'queued',
  'downloading',
  'sampling_frames',
  'detecting_cuts',
  'measuring_color',
  'finding_faces',
  'measuring_motion',
  'finding_beats_music',
  'transcribing',
  'finding_silences',
  'finding_beats',
  'mapping_style',
  'writing_plan',
  'animating_broll',
  'choosing_music',
  'cutting',
  'encoding',
  'uploading',
  'completed',
  'failed',
] as const;

export function labelFor(step: string): Label {
  return STEP_LABELS[step] ?? { en: step, 'ta-Latn': step };
}

const Pct = z.number().int().min(0).max(100);

/** SSE event shape (PRD 9.3). `phase` is the generation status. */
export const ProgressEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('progress'),
    generationId: z.uuid(),
    phase: GenerationStatus,
    step: z.string(),
    pct: Pct,
    label: Label,
  }),
  z.object({
    type: z.literal('completed'),
    generationId: z.uuid(),
    phase: z.literal('completed'),
    pct: z.literal(100),
    label: Label,
    /** Output URLs and style_match arrive with the real renderer (tasks 10-14). */
    outputAssetId: z.uuid().nullable(),
  }),
  z.object({
    type: z.literal('failed'),
    generationId: z.uuid(),
    phase: z.literal('failed'),
    code: z.string(),
    message: z.string(),
    label: Label,
  }),
]);
export type ProgressEvent = z.infer<typeof ProgressEvent>;

/** Dispatcher → worker: POST /internal/jobs/:type. */
export const JobDelivery = z
  .object({
    jobId: z.uuid(),
    generationId: z.uuid(),
    type: JobType,
    attempt: z.number().int().positive(),
    /** Where the worker POSTs JobProgressReport bodies while it runs. */
    progressUrl: z.url(),
    /** Job input; its schema depends on `type` (see jobs.ts). */
    input: z.record(z.string(), z.unknown()),
  })
  .meta({ title: 'JobDelivery' });
export type JobDelivery = z.infer<typeof JobDelivery>;

/** Worker → dispatcher progress callback. `pct` is progress within this job (0-100). */
export const JobProgressReport = z
  .object({
    step: z.string().min(1).max(64),
    pct: Pct,
  })
  .meta({ title: 'JobProgressReport' });
export type JobProgressReport = z.infer<typeof JobProgressReport>;

/** Worker error response body (non-2xx). `retryable: false` fails the generation at once. */
export const JobFailure = z
  .object({
    code: z.string().min(1).max(64),
    message: z.string().max(500),
    retryable: z.boolean().default(true),
    /** Model calls made before the failure, so they are still logged and costed (PRD 7.3). */
    aiCalls: z.array(AiCallLog).optional(),
  })
  .meta({ title: 'JobFailure' });
export type JobFailure = z.infer<typeof JobFailure>;

/**
 * Background music of a project's Reel (engine 7):
 * - `match`: a new original track composed to match the reference's music (tempo, key, style);
 * - `track`: a track from the workspace's music library (uploaded by the creator, or generated);
 * - `instagram`: no music in the file, so the creator adds the song in Instagram when posting
 *   (Instagram licenses its music library for Reels);
 * - `none`: voice only.
 */
export const MusicChoice = z
  .discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('match') }),
    z.strictObject({ mode: z.literal('track'), trackId: z.uuid() }),
    z.strictObject({ mode: z.literal('instagram') }),
    z.strictObject({ mode: z.literal('none') }),
  ])
  .meta({ id: 'MusicChoice' });
export type MusicChoice = z.infer<typeof MusicChoice>;

export const CreateProjectRequest = z.strictObject({
  referenceAssetId: z.uuid(),
  sourceAssetId: z.uuid(),
  title: z.string().min(1).max(200).optional(),
  /** The creator's Instagram handle for the follow card (with or without the @). */
  instagramHandle: z
    .string()
    .trim()
    .regex(/^@?[A-Za-z0-9._]{1,30}$/, 'expected an Instagram handle')
    .transform((h) => h.replace(/^@/, ''))
    .optional(),
  music: MusicChoice.default({ mode: 'match' }),
});
export type CreateProjectRequest = z.infer<typeof CreateProjectRequest>;

export const ProjectDto = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  referenceId: z.uuid(),
  referenceAssetId: z.uuid(),
  sourceAssetId: z.uuid(),
  music: MusicChoice,
  createdAt: z.iso.datetime(),
});
export type ProjectDto = z.infer<typeof ProjectDto>;

/** Change a project's settings before generating again. */
export const UpdateProjectRequest = z.strictObject({ music: MusicChoice });
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequest>;

/** A track in the workspace's music library. */
export const MusicTrackDto = z.object({
  id: z.uuid(),
  title: z.string(),
  artist: z.string().nullable(),
  /** `upload`: the creator's own file (they confirmed the rights); `generated`: made for them. */
  source: z.enum(['upload', 'generated']),
  licence: z.string(),
  durationSec: z.number().nullable(),
  bpm: z.number().nullable(),
  createdAt: z.iso.datetime(),
  /** Short-lived URL to preview the track. */
  previewUrl: z.url().optional(),
});
export type MusicTrackDto = z.infer<typeof MusicTrackDto>;

/** Adds an uploaded audio file (asset of kind `music`, ready) to the library. */
export const CreateMusicTrackRequest = z.strictObject({
  assetId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200).optional(),
});
export type CreateMusicTrackRequest = z.infer<typeof CreateMusicTrackRequest>;

/** The reference's music as analysed, for the creator (measured facts, and the song if named). */
export const ReferenceMusicDto = z.object({
  bpm: z.number().nullable(),
  key: z.string().nullable(),
  style: z.string().nullable(),
  /** Named by audio fingerprint (reliable). */
  match: MusicMatch.nullable(),
  /** Named by the video model only (unverified). */
  guess: z.object({ title: z.string(), artist: z.string() }).nullable(),
});
export type ReferenceMusicDto = z.infer<typeof ReferenceMusicDto>;

/** Only the first version exists in the MVP; regenerate/refine triggers come later. */
export const CreateGenerationRequest = z.strictObject({
  trigger: z.literal('initial').default('initial'),
});

export const GenerationDto = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  version: z.number().int().positive(),
  status: GenerationStatus,
  step: z.string().nullable(),
  pct: Pct,
  errorCode: z.string().nullable(),
  /** Model spend for this version so far, USD (PRD 7.7 unit economics). */
  aiCostUsd: z.number().nonnegative(),
  createdAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  /** What the video model found in the reference (engine 1); null until it has watched it. */
  referenceBreakdown: z
    .object({
      summary: z.string(),
      techniques: z.array(z.object({ technique: Technique, count: z.number().int().positive() })),
      events: z.array(
        z.object({
          at: z.number(),
          until: z.number(),
          technique: Technique,
          description: z.string(),
          text: z.string().nullable(),
        }),
      ),
      /** Which of the reference's techniques this Reel recreates; null before its plan exists. */
      coverage: z.array(TechniqueCoverage).nullable(),
    })
    .nullable(),
  /** The project's music choice, the track the Reel uses, and the reference's music. */
  music: z.object({
    choice: MusicChoice,
    track: z
      .object({
        id: z.uuid(),
        title: z.string(),
        artist: z.string().nullable(),
        source: z.enum(['upload', 'generated']),
      })
      .nullable(),
    reference: ReferenceMusicDto.nullable(),
  }),
});
export type GenerationDto = z.infer<typeof GenerationDto>;

/** A project in the list, with its latest generation (dashboard). */
export const ProjectSummary = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  latest: z
    .object({
      id: z.uuid(),
      version: z.number().int(),
      status: GenerationStatus,
      errorCode: z.string().nullable(),
    })
    .nullable(),
});
export type ProjectSummary = z.infer<typeof ProjectSummary>;

/** POST …/generations/:gid/download (PRD 9.2). */
export const DownloadResponse = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime(),
  bytes: z.number().int().nullable(),
});
export type DownloadResponse = z.infer<typeof DownloadResponse>;
