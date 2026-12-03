import { z } from 'zod';
import type { EditPlan } from './edit-plan.js';
import { Technique, type ReferenceTimeline } from './reference-timeline.js';

/**
 * Technique coverage (engine 8, measured side): for every technique the reference uses, whether
 * the EditPlan recreates it. Worked out from the plan's own elements by code, never judged by a
 * model, so the Reel page can say plainly what was copied and what was not.
 */

export const CoverageStatus = z.enum(['recreated', 'needsFootage', 'notYet']);
export type CoverageStatus = z.infer<typeof CoverageStatus>;

export const TechniqueCoverage = z.object({
  technique: Technique,
  /** Times the reference uses it. */
  inReference: z.number().int().positive(),
  status: CoverageStatus,
});
export type TechniqueCoverage = z.infer<typeof TechniqueCoverage>;

/** Techniques that need the user's own footage (their screen, product or extra clips). */
const NEEDS_FOOTAGE: ReadonlySet<Technique> = new Set([
  'screenRecording',
  'floatingCard',
  'deviceMockup',
  'brollVideo',
  'splitScreen',
]);

/** Every technique the plan's elements recreate. */
export function planTechniques(plan: EditPlan): Set<Technique> {
  const out = new Set<Technique>();
  const add = (...t: Technique[]) => t.forEach((x) => out.add(x));
  if (plan.segments.length > 1) add('cut', 'jumpCut');
  for (const s of plan.segments) {
    if (s.caption?.cues?.length || s.caption?.lines.length) add('caption');
    for (const e of s.effects ?? []) {
      if (
        e.type === 'punchZoom' ||
        e.type === 'zoomIn' ||
        e.type === 'zoomOut' ||
        e.type === 'shake'
      )
        add(e.type);
      if (e.type === 'flash') add('flash');
    }
    const tr = s.transitionOut?.type;
    if (tr === 'fade') add('crossfade');
    if (tr === 'whip') add('whip');
    if (tr === 'zoom') add('zoomTransition');
    if (tr === 'flash') add('flash');
  }
  for (const o of plan.overlays ?? []) {
    if (o.type === 'title')
      add(
        o.animation === 'typewriter'
          ? 'typewriterTitle'
          : o.animation === 'flicker'
            ? 'glowTitle'
            : 'kineticTitle',
      );
    if (o.type === 'title' && o.behind) add('textBehindSubject', 'subjectCutout');
    if (o.type === 'stamp') add('stamp');
    if (o.type === 'particles') add('particles', 'lightLeak');
    if (o.type === 'follow') add('ctaFollow');
    if (o.type === 'sticker') add('sticker', 'illustration3d', 'iconPop', 'emoji');
  }
  if (plan.backgrounds?.length) add('backgroundReplace', 'subjectCutout');
  if (plan.broll?.length) add('brollImage', 'fullscreenGraphic');
  if (plan.color) add('colorShift');
  if (plan.sfx?.length) add('sfx');
  if (plan.music) add('musicChange');
  return out;
}

/** Coverage of each technique in the reference, most used first ('other' is left out). */
export function techniqueCoverage(t: ReferenceTimeline, plan: EditPlan): TechniqueCoverage[] {
  const made = planTechniques(plan);
  const counts = new Map<Technique, number>();
  const footage = new Set<Technique>();
  for (const e of t.events) {
    if (e.technique === 'other') continue;
    counts.set(e.technique, (counts.get(e.technique) ?? 0) + 1);
    if (e.needsUserFootage) footage.add(e.technique);
  }
  return [...counts.entries()]
    .map(([technique, inReference]) => ({
      technique,
      inReference,
      status: made.has(technique)
        ? ('recreated' as const)
        : NEEDS_FOOTAGE.has(technique) || footage.has(technique)
          ? ('needsFootage' as const)
          : ('notYet' as const),
    }))
    .sort((a, b) => b.inReference - a.inReference || a.technique.localeCompare(b.technique));
}
