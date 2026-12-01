import { validatePlan, type StyleDNA } from '@replicut/schemas';
import { describe, expect, it } from 'vitest';
import { PlanImpossible, heuristicPlan, keptRanges } from '../src/heuristic.js';
import { content, style } from './fixtures.js';

describe('heuristic planner', () => {
  it('produces a valid plan from the reference style', () => {
    const c = content();
    const plan = heuristicPlan(style, c);
    expect(validatePlan(plan, { sourceDurationSec: c.durationSec })).toEqual([]);
    expect(plan.segments.length).toBeGreaterThan(3);
    expect(plan.color?.lut3d).toBe(style.visual !== 'unknown' ? style.visual.lut3d : undefined);
    expect(plan.segments.every((s) => s.crop.mode === 'face')).toBe(true);
  });

  it('cuts the silence', () => {
    const plan = heuristicPlan(style, content());
    for (const s of plan.segments) expect(s.in >= 10.1 || s.out <= 9.1).toBe(true);
    expect(keptRanges(content())).toEqual([
      [0, 9.1],
      [10.1, 24],
    ]);
  });

  it('puts the hook effect on the hook beat (PRD PL-2)', () => {
    const c = content();
    const plan = heuristicPlan(style, c);
    const hook = c.beats.find((b) => b.beat === 'hook')!;
    const placed = plan.segments.flatMap((s) =>
      (s.effects ?? []).map((e) => ({ type: e.type, src: s.in + e.at * s.speed })),
    );
    const punch = placed.find((p) => p.type === 'punchZoom');
    expect(punch).toBeDefined();
    expect(punch!.src).toBeGreaterThanOrEqual(hook.s);
    expect(punch!.src).toBeLessThanOrEqual(hook.e);
  });

  it('captions the spoken words in the reference case, highlighting key phrases', () => {
    const plan = heuristicPlan(style, content());
    const first = plan.segments[0]!.caption!;
    expect(first.lines[0]).toBe('BUSINESS START'); // style: upper case, 2 words per line
    const highlighted = plan.segments.flatMap((s) => s.caption?.highlight ?? []);
    expect(highlighted).toEqual(expect.arrayContaining(['MISTAKES']));
  });

  it('puts effects on at most half of the shots, however busy the reference', () => {
    const busy: StyleDNA = {
      ...style,
      effects: [
        { type: 'punchZoom', perMin: 60, intensity: 0.5 },
        { type: 'shake', perMin: 60, intensity: 0.5 },
      ],
    };
    const plan = heuristicPlan(busy, content());
    const withEffects = plan.segments.filter((s) => s.effects?.length).length;
    expect(withEffects).toBeLessThanOrEqual(Math.floor(plan.segments.length / 2));
  });

  it('leaves captions out when the reference has none', () => {
    const noCaptions: StyleDNA = { ...style, captions: { enabled: false } };
    expect(heuristicPlan(noCaptions, content()).segments.every((s) => !s.caption)).toBe(true);
  });

  it('refuses a source with under 7 s of usable footage', () => {
    const short = { ...content(), durationSec: 6, transcript: [], silences: [], beats: [] };
    expect(() => heuristicPlan(style, short)).toThrow(PlanImpossible);
  });
});
