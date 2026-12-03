import type { EditPlan, EffectType, TransitionType } from '@replicut/schemas';

type Effect = NonNullable<EditPlan['segments'][number]['effects']>[number];

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const W = 1080;
const H = 1920;

/** scale by an expression Z(t), then crop back to 1080x1920 around the centre. */
const zoom = (z: string) => [
  `scale=w='trunc(${W}*(${z})/2)*2':h='trunc(${H}*(${z})/2)*2':eval=frame`,
  `crop=${W}:${H}:(in_w-${W})/2:(in_h-${H})/2`,
];

/**
 * The effect library (PRD RN-5): FFmpeg filters for one effect inside one segment. `t` is
 * segment-local time; `dur` is the segment's output length. Typed by EffectType, so a new effect
 * type in @replicut/schemas fails to compile until it is implemented here.
 */
export const EFFECTS: Record<EffectType, (e: Effect, dur: number) => string[]> = {
  /** Jump in by up to 25% and hold until the cut. */
  punchZoom: (e) =>
    zoom(`1+${r3(0.25 * e.intensity)}*gte(t,${r3(e.at)})*min(1,(t-${r3(e.at)})/0.06)`),
  /** Slow push in across the segment (up to 15%). */
  zoomIn: (e, dur) => zoom(`1+${r3(0.15 * e.intensity)}*min(1,t/${r3(Math.max(dur, 0.1))})`),
  /** Slow pull out across the segment. */
  zoomOut: (e, dur) => zoom(`1+${r3(0.15 * e.intensity)}*max(0,1-t/${r3(Math.max(dur, 0.1))})`),
  /** Handheld jitter for 0.5 s (up to 30 px). */
  shake: (e) => {
    const amp = r3(30 * e.intensity);
    const on = `between(t,${r3(e.at)},${r3(e.at + 0.5)})`;
    return [
      `scale=${W + 64}:${H + 112}`,
      `crop=${W}:${H}:x='32+${amp}*${on}*sin(t*47)':y='56+${amp}*${on}*cos(t*39)'`,
    ];
  },
  /** Horizontal directional blur for 0.4 s (tmix with a timeline window corrupts frames). */
  motionBlur: (e) => [
    `dblur=angle=0:radius=${Math.round(4 + e.intensity * 16)}:enable='between(t,${r3(e.at)},${r3(e.at + 0.4)})'`,
  ],
  /** White flash that fades over 0.25 s. */
  flash: (e) => [
    `eq=brightness='${r3(0.9 * e.intensity)}*gte(t,${r3(e.at)})*max(0,1-(t-${r3(e.at)})/0.25)':eval=frame`,
  ],
};

/**
 * Transitions (PRD RN-5) as xfade transitions; null means a plain cut. `matchCut` is a cut placed
 * on matching motion by the planner, so it renders as a cut.
 */
export const TRANSITIONS: Record<TransitionType, string | null> = {
  cut: null,
  matchCut: null,
  fade: 'fade',
  flash: 'fadewhite',
  whip: 'slideleft',
  zoom: 'zoomin',
};

export function effectFilters(effects: Effect[] | undefined, dur: number): string[] {
  return (effects ?? []).flatMap((e) => EFFECTS[e.type](e, dur));
}
