import { z } from 'zod';
import {
  Energy,
  EffectType,
  HexColor,
  StorageUri,
  StoryBeat,
  TransitionType,
  Unit,
} from './common.js';

/**
 * StyleDNA v1: how a reference video is edited (PRD 7.4).
 *
 * Every dimension is either measured/judged or the literal "unknown" (PRD AN-1), so the analyzer
 * never has to invent a value it could not determine.
 */
const unknown = z.literal('unknown');
const orUnknown = <T extends z.ZodType>(schema: T) => z.union([schema, unknown]);

export const Visual = z
  .strictObject({
    brightness: Unit,
    contrast: Unit,
    saturation: Unit,
    temperature: Unit,
    tint: Unit,
    palette: z.array(HexColor).min(1).max(12),
    grain: Unit,
    vignette: Unit,
    look: z.string().min(1),
    lut3d: StorageUri.optional(),
  })
  .meta({ id: 'Visual' });

export const Composition = z
  .strictObject({
    subjectPosition: z.string().min(1),
    faceCrop: z.string().min(1),
    headroom: z.string().min(1),
    dynamicReframing: z.boolean(),
  })
  .meta({ id: 'Composition' });

export const Pace = z
  .enum(['very-slow', 'slow', 'medium', 'fast', 'very-fast'])
  .meta({ id: 'Pace' });

export const Editing = z
  .strictObject({
    pace: Pace,
    avgShotSec: z.number().positive(),
    shotSecP90: z.number().positive(),
    cutsPerMin: z.number().nonnegative(),
    beatSynced: z.boolean(),
    speedRamps: z.boolean(),
  })
  .meta({ id: 'Editing' });

const CaptionsOff = z.strictObject({ enabled: z.literal(false) }).meta({ id: 'CaptionsOff' });
const CaptionsOn = z
  .strictObject({
    enabled: z.literal(true),
    style: z.string().min(1),
    wordsPerLine: z.number().int().min(1).max(10),
    case: z.enum(['upper', 'lower', 'sentence', 'title']),
    font: z.string().min(1),
    position: z.string().min(1),
    highlightKeywords: z.boolean(),
    highlightColor: HexColor.optional(),
    animation: z.string().min(1),
  })
  .meta({ id: 'CaptionsOn' });
export const Captions = z
  .discriminatedUnion('enabled', [CaptionsOff, CaptionsOn])
  .meta({ id: 'Captions' });

export const EffectUsage = z
  .strictObject({
    type: EffectType,
    perMin: z.number().nonnegative(),
    intensity: Unit,
  })
  .meta({ id: 'EffectUsage' });

export const TransitionUsage = z
  .strictObject({
    type: TransitionType,
    share: Unit,
  })
  .meta({ id: 'TransitionUsage' });

/** A song recognised in the reference's music (audio fingerprint), for the creator to look up. */
export const MusicMatch = z
  .strictObject({
    title: z.string().min(1).max(200),
    artist: z.string().min(1).max(200),
    /** Where in the song the reference's music starts, in seconds, when the service says. */
    offsetSec: z.number().nonnegative().optional(),
    /** Song page (streaming links) from the recognition service. */
    link: z.url().optional(),
  })
  .meta({ id: 'MusicMatch' });

export const Music = z
  .strictObject({
    bpm: z.number().positive().max(300),
    energy: Energy,
    mood: z.string().min(1),
    duckUnderSpeech: z.boolean(),
    /** Measured on the music with the voice separated out (never reused in a render). */
    key: z.string().min(1).max(20).optional(),
    /** Music loudness under the voice, dB relative to the speech (e.g. -14). */
    levelDb: z.number().min(-60).max(12).optional(),
    /** Share of the Reel with music playing. */
    presence: z.number().min(0).max(1).optional(),
    startSec: z.number().nonnegative().optional(),
    endSec: z.number().nonnegative().optional(),
    match: MusicMatch.optional(),
  })
  .meta({ id: 'Music' });

export const StructureBeat = z
  .strictObject({
    beat: StoryBeat,
    share: Unit,
  })
  .meta({ id: 'StructureBeat' });

/** Names of the StyleDNA dimensions; also the keys of `confidence`. */
export const STYLE_DIMENSIONS = [
  'visual',
  'composition',
  'editing',
  'captions',
  'effects',
  'transitions',
  'music',
  'structure',
] as const;
export const StyleDimension = z.enum(STYLE_DIMENSIONS).meta({ id: 'StyleDimension' });
export type StyleDimension = z.infer<typeof StyleDimension>;

export const StyleDNA = z
  .strictObject({
    version: z.literal(1),
    visual: orUnknown(Visual),
    composition: orUnknown(Composition),
    editing: orUnknown(Editing),
    captions: orUnknown(Captions),
    effects: orUnknown(z.array(EffectUsage)),
    transitions: orUnknown(z.array(TransitionUsage)),
    music: orUnknown(Music),
    structure: orUnknown(z.array(StructureBeat)),
    /** Optional per-dimension confidence (0–1) for judged values. */
    confidence: z.partialRecord(StyleDimension, Unit).optional(),
  })
  .meta({ title: 'StyleDNA' });
export type StyleDNA = z.infer<typeof StyleDNA>;
