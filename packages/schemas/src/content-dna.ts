import { z } from 'zod';
import { Seconds, StorageUri, StoryBeat, Unit, endNotBeforeStart } from './common.js';

/** ContentDNA v1: what is in the user's source video (PRD 7.4). */

/** One transcribed word with start/end seconds (word-level timestamps, PRD AN-2). */
export const Word = z
  .strictObject({ w: z.string().min(1), s: Seconds, e: Seconds })
  .refine(...endNotBeforeStart)
  .meta({ id: 'Word' });

export const Shot = z
  .strictObject({ s: Seconds, e: Seconds, faceBoxes: StorageUri.optional() })
  .refine(...endNotBeforeStart)
  .meta({ id: 'Shot' });

export const Beat = z
  .strictObject({ beat: StoryBeat, s: Seconds, e: Seconds, text: z.string(), score: Unit })
  .refine(...endNotBeforeStart)
  .meta({ id: 'Beat' });

export const Silence = z
  .strictObject({ s: Seconds, e: Seconds })
  .refine(...endNotBeforeStart)
  .meta({ id: 'Silence' });

/** Largest face at one moment, in 0-1 frame coordinates (drives face-aware 9:16 crop, RN-2). */
export const FacePoint = z
  .strictObject({
    t: Seconds,
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().min(0).max(1),
    h: z.number().min(0).max(1),
  })
  .meta({ id: 'FacePoint' });

export const ContentDNA = z
  .strictObject({
    version: z.literal(1),
    durationSec: z.number().positive(),
    /** BCP 47-style language tag of the speech, e.g. `ta-en` for code-mixed Tanglish. */
    language: z.string().min(2),
    transcript: z.array(Word),
    shots: z.array(Shot),
    beats: z.array(Beat),
    keyPhrases: z.array(z.string().min(1)),
    silences: z.array(Silence),
    /** Non-lexical fillers ("um", "aah", "enna") found in the transcript. */
    fillers: z.array(Word).optional(),
    /** Integrated loudness of the source, LUFS. */
    loudnessLufs: z.number().max(0).optional(),
    /** Face track sampled a few times per second; empty when no face is visible. */
    faceTrack: z.array(FacePoint).optional(),
  })
  .meta({ title: 'ContentDNA' });
export type ContentDNA = z.infer<typeof ContentDNA>;
