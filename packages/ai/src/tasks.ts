import {
  Beat,
  Captions,
  ContentDNA,
  EffectUsage,
  EditEvent,
  ReferenceMusic,
  ReferenceTimeline,
  StyleDNA,
  TransitionUsage,
  snapTimeline,
  validateTimeline,
  type StoryBeat,
} from '@replicut/schemas';
import { z } from 'zod';
import type { AiService } from './service.js';

/** What the vision model adds to a measured StyleDNA (prompt style-judge). */
export const StyleJudgement = z.object({
  captions: z.union([Captions, z.literal('unknown')]),
  transitions: z.array(TransitionUsage).max(6),
  extraEffects: z.array(EffectUsage).max(6),
  musicMood: z.string().min(1).max(40).nullable(),
});
export type StyleJudgement = z.infer<typeof StyleJudgement>;

/** What the text model adds to a ContentDNA (prompt content-beats). */
export const ContentLabels = z.object({
  beats: z.array(Beat).max(12),
  keyPhrases: z.array(z.string().min(1).max(60)).max(8),
});
export type ContentLabels = z.infer<typeof ContentLabels>;

/** Measured fields only, as compact JSON for the prompt. */
function measuredSummary(style: StyleDNA): string {
  const { visual, editing, effects, transitions, music } = style;
  return JSON.stringify({ visual, editing, effects, transitions, music });
}

/** Merges a judgement into a StyleDNA without touching measured numbers. */
export function applyJudgement(style: StyleDNA, j: StyleJudgement): StyleDNA {
  const measuredEffects = style.effects === 'unknown' ? [] : style.effects;
  const known = new Set(measuredEffects.map((e) => e.type));
  const shares = j.transitions.reduce((sum, t) => sum + t.share, 0);
  return StyleDNA.parse({
    ...style,
    captions: j.captions,
    transitions: j.transitions.length > 0 && shares <= 1.05 ? j.transitions : style.transitions,
    effects: [...measuredEffects, ...j.extraEffects.filter((e) => !known.has(e.type))],
    music:
      style.music !== 'unknown' && j.musicMood
        ? { ...style.music, mood: j.musicMood }
        : style.music,
    confidence: { ...style.confidence, captions: j.captions === 'unknown' ? 0 : 0.8 },
  });
}

/** Vision pass over the reference frames (PRD 7.1 engine 1). */
export async function judgeStyle(
  ai: AiService,
  style: StyleDNA,
  frames: string[],
): Promise<StyleDNA> {
  const { data } = await ai.run({
    promptId: 'style-judge',
    schema: StyleJudgement,
    vars: { measured: measuredSummary(style) },
    images: frames,
  });
  return applyJudgement(style, data);
}

/** Groups words into timed lines ("[s-e] text") for the prompt: breaks at pauses or 12 words. */
export function transcriptLines(content: ContentDNA): string {
  const lines: string[] = [];
  let s = 0;
  let e = 0;
  let words: string[] = [];
  const flush = () => {
    if (words.length) lines.push(`[${s.toFixed(2)}-${e.toFixed(2)}] ${words.join(' ')}`);
    words = [];
  };
  for (const w of content.transcript) {
    if (words.length && (w.s - e > 0.6 || words.length >= 12)) flush();
    if (!words.length) s = w.s;
    words.push(w.w);
    e = w.e;
  }
  flush();
  return lines.join('\n');
}

/** Code checks on model beats: inside the video, ordered, not overlapping. */
export function beatErrors(beats: z.infer<typeof Beat>[], durationSec: number): string[] {
  const errors: string[] = [];
  beats.forEach((b, i) => {
    if (b.e > durationSec + 0.05)
      errors.push(`beats.${i}: ends at ${b.e} s, after the video (${durationSec} s)`);
    const prev = beats[i - 1];
    if (prev && b.s < prev.e - 0.05)
      errors.push(`beats.${i}: starts at ${b.s} s, before beat ${i - 1} ends`);
  });
  return errors;
}

/** Text pass over the transcript (PRD 7.1 engine 2, AN-3). */
export async function labelContent(ai: AiService, content: ContentDNA): Promise<ContentDNA> {
  if (content.transcript.length === 0) return heuristicBeats(content);
  const { data } = await ai.run({
    promptId: 'content-beats',
    schema: ContentLabels,
    vars: { duration: content.durationSec.toFixed(2), transcript: transcriptLines(content) },
    validate: (labels) => beatErrors(labels.beats, content.durationSec),
  });
  return ContentDNA.parse({ ...content, beats: data.beats, keyPhrases: data.keyPhrases });
}

/**
 * Deterministic beats without a model (offline mode, or no speech): hook, explanation, cta by
 * position. Low scores mark them as guesses.
 */
export function heuristicBeats(content: ContentDNA): ContentDNA {
  const d = content.durationSec;
  const hookEnd = Math.min(3, d * 0.15);
  const ctaStart = Math.max(hookEnd, d - Math.min(3, d * 0.15));
  const text = (s: number, e: number) =>
    content.transcript
      .filter((w) => w.s >= s && w.e <= e)
      .map((w) => w.w)
      .join(' ');
  const beats: { beat: StoryBeat; s: number; e: number }[] = [
    { beat: 'hook', s: 0, e: hookEnd },
    { beat: 'explanation', s: hookEnd, e: ctaStart },
    { beat: 'cta', s: ctaStart, e: d },
  ];
  return ContentDNA.parse({
    ...content,
    beats: beats
      .filter((b) => b.e - b.s > 0.05)
      .map((b) => ({ ...b, s: round(b.s), e: round(b.e), text: text(b.s, b.e), score: 0.3 })),
  });
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Reference decomposition (engine 1): a video model watches the whole reference with its audio
 * and lists every edit event, layer by layer. Code checks the times and snaps them to measured
 * scene cuts.
 */
/**
 * What the video model may return: the timeline with no length limit on its prose (models write
 * long summaries); it is trimmed to the stored limits before use.
 */
const TimelineReply = ReferenceTimeline.extend({
  summary: z.string().min(1),
  events: z.array(EditEvent.extend({ description: z.string().min(1) })).max(250),
  music: ReferenceMusic.extend({
    style: z.string().min(1),
    title: z.string().min(1).nullable(),
    artist: z.string().min(1).nullable(),
  })
    .nullable()
    .optional(),
});

export async function decomposeReference(
  ai: AiService,
  videoDataUrl: string,
  durationSec: number,
  cuts: number[],
): Promise<ReferenceTimeline> {
  const { data } = await ai.run({
    promptId: 'reference-decompose',
    schema: TimelineReply,
    vars: {
      durationSec: durationSec.toFixed(2),
      cuts: cuts.length ? cuts.map((c) => c.toFixed(2)).join(', ') : '(none detected)',
    },
    videos: [videoDataUrl],
    validate: (t) => validateTimeline(t, durationSec),
    temperature: 0.1,
  });
  const trimmed = ReferenceTimeline.parse({
    summary: data.summary.slice(0, 1500),
    events: data.events.map((e) => ({ ...e, description: e.description.slice(0, 400) })),
    music: data.music
      ? {
          style: data.music.style.slice(0, 400),
          // A name without its artist (or the reverse) is not a recognised song.
          title: data.music.title && data.music.artist ? data.music.title.slice(0, 200) : null,
          artist: data.music.title && data.music.artist ? data.music.artist.slice(0, 200) : null,
        }
      : null,
  });
  return snapTimeline(trimmed, durationSec, cuts);
}
