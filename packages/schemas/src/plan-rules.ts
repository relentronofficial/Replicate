import { planDurationSec, segmentFrames, OUTPUT_FPS, type EditPlan } from './edit-plan.js';
import type { CaptionStyle } from './jobs.js';
import type { StyleDNA } from './style-dna.js';

/** Reel length limits (PRD PL-1). */
export const PLAN_LIMITS = {
  minSec: 7,
  maxSec: 90,
  maxCaptionChars: 30,
  maxCaptionLines: 3,
  maxTitleChars: 14,
} as const;

/** Visible characters (grapheme clusters), so Tamil vowel signs count with their consonant. */
function graphemes(text: string): number {
  return [...new Intl.Segmenter('ta', { granularity: 'grapheme' }).segment(text)].length;
}

/**
 * Code checks on an EditPlan beyond its schema (PRD 7.4 plan validator). Returns one specific
 * message per problem; an empty list means the plan is valid.
 */
export function validatePlan(plan: EditPlan, ctx: { sourceDurationSec: number }): string[] {
  const errors: string[] = [];
  plan.segments.forEach((s, i) => {
    const at = `segments.${i}`;
    if (s.out > ctx.sourceDurationSec + 0.05) {
      errors.push(`${at}: ends at ${s.out} s, after the source (${ctx.sourceDurationSec} s)`);
    }
    if (s.out <= s.in) errors.push(`${at}: out (${s.out}) must be after in (${s.in})`);
    const dur = segmentFrames(s) / OUTPUT_FPS;
    plan.segments.slice(0, i).forEach((p, j) => {
      if (s.in < p.out - 0.01 && p.in < s.out - 0.01) {
        errors.push(
          `${at}: source range ${s.in}-${s.out} s overlaps segments.${j} (${p.in}-${p.out} s)`,
        );
      }
    });
    s.effects?.forEach((e, k) => {
      if (e.at > dur)
        errors.push(
          `${at}.effects.${k}: at ${e.at} s is after the segment ends (${dur.toFixed(2)} s)`,
        );
    });
    const next = plan.segments[i + 1];
    if (s.transitionOut && s.transitionOut.type !== 'cut' && next) {
      const shortest = Math.min(dur, segmentFrames(next) / OUTPUT_FPS);
      if (s.transitionOut.dur >= shortest) {
        errors.push(
          `${at}.transitionOut: ${s.transitionOut.dur} s is not shorter than the segments it joins`,
        );
      }
    }
    const tooLong = (line: string, where: string) => {
      if (graphemes(line) > PLAN_LIMITS.maxCaptionChars) {
        errors.push(
          `${where}: ${graphemes(line)} characters; keep lines to ${PLAN_LIMITS.maxCaptionChars} so captions stay inside the safe zone`,
        );
      }
    };
    s.caption?.lines.forEach((line, k) => tooLong(line, `${at}.caption.lines.${k}`));
    s.caption?.cues?.forEach((c, k) => {
      const where = `${at}.caption.cues.${k}`;
      c.lines.forEach((line, l) => tooLong(line, `${where}.lines.${l}`));
      if (c.until <= c.at) errors.push(`${where}: until (${c.until}) must be after at (${c.at})`);
      if (c.at >= dur)
        errors.push(`${where}: at ${c.at} s is after the segment ends (${dur.toFixed(2)} s)`);
      const prev = s.caption?.cues?.[k - 1];
      if (prev && c.at < prev.until - 0.01)
        errors.push(`${where}: starts at ${c.at} s, before cue ${k - 1} ends`);
    });
  });
  const total = planDurationSec(plan);
  plan.overlays?.forEach((o, k) => {
    const where = `overlays.${k}`;
    if (o.until <= o.at) errors.push(`${where}: until (${o.until}) must be after at (${o.at})`);
    if (o.at >= total)
      errors.push(`${where}: at ${o.at} s is after the Reel ends (${total.toFixed(2)} s)`);
    // Particles may run for a whole section; text and cards are short.
    const maxSec =
      o.type === 'particles' ? 12 : o.type === 'follow' || o.type === 'sticker' ? 5 : 4;
    if (o.until - o.at > maxSec)
      errors.push(
        `${where}: shown ${(o.until - o.at).toFixed(2)} s; keep ${o.type} to ${maxSec} s`,
      );
    const lines =
      o.type === 'title' ? [o.text, o.accent ?? ''] : o.type === 'stamp' ? [o.text] : [];
    for (const line of lines) {
      if (graphemes(line) > PLAN_LIMITS.maxTitleChars)
        errors.push(
          `${where}: "${line}" has ${graphemes(line)} characters; keep titles to ${PLAN_LIMITS.maxTitleChars}`,
        );
    }
    // Text and cards never overlap each other (particles can run under them).
    // Stickers may sit beside a title (as in pro edits); other text and cards never overlap.
    const layered = (t: string) => t === 'particles' || t === 'sticker';
    if (!layered(o.type)) {
      const clash = plan.overlays?.findIndex(
        (p, j) => j < k && !layered(p.type) && o.at < p.until - 0.01 && p.at < o.until - 0.01,
      );
      if (clash !== undefined && clash >= 0)
        errors.push(`${where}: overlaps overlay ${clash} (${o.at}-${o.until} s)`);
    }
  });
  plan.backgrounds?.forEach((b, k) => {
    const where = `backgrounds.${k}`;
    if (b.until - b.at < 1)
      errors.push(`${where}: shown under 1 s; keep backgrounds to 1 s or more`);
    if (b.at >= total)
      errors.push(`${where}: at ${b.at} s is after the Reel ends (${total.toFixed(2)} s)`);
    const prev = plan.backgrounds?.[k - 1];
    if (prev && b.at < prev.until - 0.01)
      errors.push(`${where}: starts at ${b.at} s, before background ${k - 1} ends`);
  });
  plan.broll?.forEach((b, k) => {
    const where = `broll.${k}`;
    if (b.until - b.at < 0.8 || b.until - b.at > 4)
      errors.push(`${where}: shown ${(b.until - b.at).toFixed(2)} s; keep B-roll to 0.8-4 s`);
    if (b.at >= total)
      errors.push(`${where}: at ${b.at} s is after the Reel ends (${total.toFixed(2)} s)`);
    const prev = plan.broll?.[k - 1];
    if (prev && b.at < prev.until - 0.01)
      errors.push(`${where}: starts at ${b.at} s, before B-roll ${k - 1} ends`);
  });
  plan.sfx?.forEach((x, k) => {
    if (x.at >= total)
      errors.push(`sfx.${k}: at ${x.at} s is after the Reel ends (${total.toFixed(2)} s)`);
  });
  if (total < PLAN_LIMITS.minSec || total > PLAN_LIMITS.maxSec) {
    errors.push(
      `total length ${total.toFixed(2)} s is outside ${PLAN_LIMITS.minSec}-${PLAN_LIMITS.maxSec} s`,
    );
  }
  return errors;
}

/** Renderer caption look from the reference's StyleDNA; null means no captions. */
export function captionStyleFor(captions: StyleDNA['captions']): CaptionStyle | null {
  const fallback: CaptionStyle = {
    preset: 'clean',
    case: 'sentence',
    position: 'lower',
    highlightColor: '#f4c542',
    animation: 'pop',
  };
  if (captions === 'unknown') return fallback;
  if (!captions.enabled) return null;
  const style = captions.style.toLowerCase();
  const position = captions.position.toLowerCase();
  const animation = captions.animation.toLowerCase();
  return {
    preset: style.includes('kinetic')
      ? 'kinetic-bold'
      : style.includes('box')
        ? 'boxed'
        : /subtle|minimal/.test(style)
          ? 'subtle'
          : 'clean',
    case: captions.case,
    position: /upper|top/.test(position)
      ? 'upper'
      : /center|middle/.test(position) && !/lower/.test(position)
        ? 'center'
        : 'lower',
    highlightColor: captions.highlightColor ?? fallback.highlightColor,
    animation: animation.includes('fade')
      ? 'fade'
      : animation.includes('slide')
        ? 'slide'
        : animation === 'none'
          ? 'none'
          : 'pop',
  };
}
