import { EditPlan, PLAN_LIMITS, validatePlan } from '@replicut/schemas';
import { z } from 'zod';
import type { AiService } from './service.js';

export type CaptionScript = 'latn' | 'taml' | 'mixed';

const SCRIPT_NAMES: Record<CaptionScript, string> = {
  latn: 'Tanglish written in Latin letters',
  taml: 'Tamil script',
  mixed: 'Tamil script for Tamil words and Latin letters for English words',
};

/** What the model returns for the caption pass: new text for each cue, by id. */
export const CaptionText = z.object({
  cues: z
    .array(
      z.object({
        id: z.string().min(1),
        lines: z.array(z.string().min(1)).min(1).max(PLAN_LIMITS.maxCaptionLines),
        highlight: z.array(z.string().min(1)).max(3),
      }),
    )
    .max(400),
  /** Keyword titles: the cue whose words contain the keyword, and the title text. */
  titles: z
    .array(
      z.object({
        id: z.string().min(1),
        text: z.string().min(1).max(14),
        accent: z.string().min(1).max(14).optional(),
        /** Number of the reference event this title recreates (its look and motion are copied). */
        ref: z.number().int().nonnegative().optional(),
      }),
    )
    .max(20)
    .default([]),
  /** Stamps recreating the reference's stamps, on the cue that plays the same role. */
  stamps: z
    .array(
      z.object({
        id: z.string().min(1),
        text: z.string().min(1).max(14),
        ref: z.number().int().nonnegative().optional(),
      }),
    )
    .max(6)
    .default([]),
  /** Stickers or 3D illustrations recreating the reference's, drawn for this speech's topic. */
  stickers: z
    .array(
      z.object({
        id: z.string().min(1),
        /** What the image shows, generic: no text, brands, logos or real people. */
        subject: z.string().min(3).max(200),
        ref: z.number().int().nonnegative().optional(),
      }),
    )
    .max(4)
    .default([]),
  /** Background replacements recreating the reference's: the cue where each starts and a scene. */
  backgrounds: z
    .array(
      z.object({
        id: z.string().min(1),
        /** The backdrop: a place or abstract scene, no people, no text, no brands. */
        scene: z.string().min(3).max(200),
        ref: z.number().int().nonnegative().optional(),
      }),
    )
    .max(3)
    .default([]),
  /** B-roll cutaways recreating the reference's: the cue they cover and the image to show. */
  broll: z
    .array(
      z.object({
        id: z.string().min(1),
        /** The image: a concrete scene that shows what is said, no text, brands or real people. */
        scene: z.string().min(3).max(200),
        ref: z.number().int().nonnegative().optional(),
      }),
    )
    .max(4)
    .default([]),
});
export type BackgroundChoice = CaptionText['backgrounds'][number];
export type BrollChoice = CaptionText['broll'][number];
export type TitleChoice = CaptionText['titles'][number];
export type StampChoice = CaptionText['stamps'][number];
export type StickerChoice = CaptionText['stickers'][number];
export type CaptionText = z.infer<typeof CaptionText>;

interface CueRef {
  id: string;
  seg: number;
  cue: number;
  text: string;
}

function cueRefs(plan: EditPlan): CueRef[] {
  return plan.segments.flatMap((s, seg) =>
    (s.caption?.cues ?? []).map((c, cue) => ({
      id: `${seg}.${cue}`,
      seg,
      cue,
      text: c.lines.join(' / '),
    })),
  );
}

/** Puts the model's caption text into the plan's cues; timings and everything else stay. */
export function applyCaptionText(plan: EditPlan, text: CaptionText): EditPlan {
  const byId = new Map(text.cues.map((c) => [c.id, c]));
  return EditPlan.parse({
    ...plan,
    segments: plan.segments.map((s, seg) => {
      const [first] = s.caption?.cues ?? [];
      if (!s.caption?.cues || !first) return s;
      const cues = s.caption.cues.map((c, k) => {
        const t = byId.get(`${seg}.${k}`);
        if (!t) return c;
        // Word timings survive a rewrite only when the word count is unchanged.
        const tokens = t.lines.join(' ').split(/\s+/).filter(Boolean);
        const words =
          c.words && c.words.length === tokens.length
            ? c.words.map((w, i) => ({ w: tokens[i] ?? w.w, at: w.at }))
            : undefined;
        return {
          at: c.at,
          until: c.until,
          lines: t.lines,
          ...(t.highlight.length ? { highlight: t.highlight } : {}),
          ...(words ? { words } : {}),
        };
      });
      return {
        ...s,
        caption: {
          ...s.caption,
          lines: cues[0]?.lines ?? first.lines,
          highlight: [...new Set(cues.flatMap((c) => c.highlight ?? []))].slice(0, 6),
          cues,
        },
      };
    }),
  });
}

/**
 * Caption pass (PRD 7.1 engine 3, judgement only): the plan's structure, cuts and caption
 * timings come from code; the reasoning model rewrites each caption cue's words in the chosen
 * script, fixing recognition errors, and picks the words to highlight. Every cue must come back,
 * and the result must pass the plan validator.
 */
export async function writeCaptions(
  ai: AiService,
  plan: EditPlan,
  script: CaptionScript,
  sourceDurationSec: number,
  keyPhrases: string[],
  titleCount = 0,
  /** The reference's text and graphic events, one per line (see referenceBrief). */
  reference = '(no reference timeline)',
): Promise<{
  plan: EditPlan;
  titles: TitleChoice[];
  stamps: StampChoice[];
  stickers: StickerChoice[];
  backgrounds: BackgroundChoice[];
  broll: BrollChoice[];
}> {
  const refs = cueRefs(plan);
  if (refs.length === 0)
    return { plan, titles: [], stamps: [], stickers: [], backgrounds: [], broll: [] };
  const { data } = await ai.run({
    promptId: 'edit-captions',
    schema: CaptionText,
    vars: {
      script: SCRIPT_NAMES[script],
      maxChars: String(PLAN_LIMITS.maxCaptionChars),
      keyPhrases: keyPhrases.join(', ') || '(none)',
      cues: refs.map((r) => `${r.id}: ${r.text}`).join('\n'),
      titleCount: String(titleCount),
      reference,
    },
    validate: (text) => {
      const ids = new Set(text.cues.map((c) => c.id));
      const missing = refs.filter((r) => !ids.has(r.id)).map((r) => r.id);
      const errors = missing.length ? [`missing cues: ${missing.join(', ')}`] : [];
      const unknown = [
        ...text.titles,
        ...text.stamps,
        ...text.stickers,
        ...text.backgrounds,
        ...text.broll,
      ].filter((t) => !refs.some((r) => r.id === t.id));
      if (unknown.length)
        errors.push(`titles or stamps name unknown cues: ${unknown.map((t) => t.id).join(', ')}`);
      try {
        return [...errors, ...validatePlan(applyCaptionText(plan, text), { sourceDurationSec })];
      } catch (err) {
        return [...errors, String(err).slice(0, 300)];
      }
    },
    temperature: 0.2,
  });
  return {
    plan: applyCaptionText(plan, data),
    titles: data.titles,
    stamps: data.stamps,
    stickers: data.stickers,
    backgrounds: data.backgrounds,
    broll: data.broll,
  };
}
