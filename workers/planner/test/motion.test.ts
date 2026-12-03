import { planDurationSec, validatePlan, type StyleDNA } from '@replicut/schemas';
import { describe, expect, it } from 'vitest';
import { heuristicPlan } from '../src/heuristic.js';
import { decorate, ruleTitles, titleColour } from '../src/motion.js';
import { content, style } from './fixtures.js';

describe('keyword titles and sound design', () => {
  it('spreads rule titles about 6 s apart and keeps the plan valid', () => {
    const c = content();
    const base = heuristicPlan(style, c);
    const choices = ruleTitles(base, c.keyPhrases);
    const wanted = Math.round(planDurationSec(base) / 6);
    expect(choices.length).toBeGreaterThanOrEqual(wanted - 1);
    expect(choices.length).toBeLessThanOrEqual(wanted);
    const plan = decorate(base, style, c, choices);
    expect(validatePlan(plan, { sourceDurationSec: c.durationSec })).toEqual([]);
    const overlays = plan.overlays ?? [];
    expect(overlays.length).toBe(choices.length);
    overlays.forEach((o, k) => {
      expect(o.until - o.at).toBeGreaterThanOrEqual(0.8);
      if (k > 0) expect(o.at - overlays[k - 1]!.until).toBeGreaterThanOrEqual(0.05);
      expect(o.type === 'title' && o.text).toBe(o.type === 'title' && o.text.toUpperCase());
    });
    // A pop or boom on every title, and effects never closer than 0.4 s.
    const sfx = plan.sfx ?? [];
    for (const o of overlays) expect(sfx.some((x) => x.at === o.at)).toBe(true);
    sfx.forEach((x, k) => k > 0 && expect(x.at - sfx[k - 1]!.at).toBeGreaterThanOrEqual(0.4));
  });

  it('prefers key phrases for titles', () => {
    const c = content();
    const titles = ruleTitles(heuristicPlan(style, c), ['mistakes']);
    expect(titles.map((t) => t.text)).toContain('MISTAKES');
  });

  it('drops titles that would overlap and ignores unknown cues', () => {
    const c = content();
    const base = heuristicPlan(style, c);
    const plan = decorate(base, style, c, [
      { id: '0.0', text: 'ONE' },
      { id: '0.0', text: 'TWO' },
      { id: '99.0', text: 'NOPE' },
    ]);
    expect(plan.overlays?.map((o) => o.type === 'title' && o.text)).toEqual(['ONE']);
  });

  it('colours titles with the reference highlight, else its most vivid colour', () => {
    expect(titleColour(style)).toMatch(/^#[0-9a-f]{6}$/i);
    const vivid: StyleDNA = {
      ...style,
      captions: { enabled: false },
      visual:
        style.visual === 'unknown'
          ? style.visual
          : { ...style.visual, palette: ['#171522', '#f2f3f4', '#7c3aed', '#5d4e54'] },
    };
    expect(titleColour(vivid)).toBe('#7c3aed');
  });
});
