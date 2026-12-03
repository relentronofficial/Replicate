import { describe, expect, it } from 'vitest';
import type { EditPlan, ReferenceTimeline } from '../src/index.js';
import { planTechniques, techniqueCoverage } from '../src/index.js';

const ev = (
  technique: ReferenceTimeline['events'][number]['technique'],
  needsUserFootage = false,
) => ({
  at: 0,
  until: 1,
  layer: 'graphic' as const,
  technique,
  description: 'x',
  text: null,
  position: null,
  animation: null,
  colors: [],
  font: null,
  trigger: null,
  assetPrompt: null,
  needsUserFootage,
});

const plan: EditPlan = {
  version: 1,
  output: { w: 1080, h: 1920, fps: 30 },
  segments: [
    {
      src: 'source',
      in: 0,
      out: 2,
      speed: 1,
      crop: { mode: 'center', scale: 1 },
      effects: [{ type: 'punchZoom', at: 0.5, intensity: 0.5 }],
      transitionOut: { type: 'whip', dur: 0.2 },
    },
    { src: 'source', in: 3, out: 5, speed: 1, crop: { mode: 'center', scale: 1 } },
  ],
  overlays: [
    {
      type: 'title',
      at: 0,
      until: 1.5,
      text: 'LEADS',
      look: 'glow',
      color: '#ffcc00',
      animation: 'typewriter',
    },
  ],
  backgrounds: [{ at: 1, until: 3, assetId: 'background-0', motion: 'push' }],
};

describe('technique coverage', () => {
  it('maps plan elements to techniques', () => {
    const made = planTechniques(plan);
    for (const t of ['cut', 'punchZoom', 'whip', 'typewriterTitle', 'backgroundReplace'] as const)
      expect(made.has(t)).toBe(true);
    expect(made.has('glowTitle')).toBe(false);
    expect(made.has('caption')).toBe(false);
  });

  it('marks each reference technique recreated, needing footage or not yet', () => {
    const timeline: ReferenceTimeline = {
      summary: 's',
      events: [
        ev('typewriterTitle'),
        ev('typewriterTitle'),
        ev('screenRecording'),
        ev('brollImage', true),
        ev('glitch'),
        ev('other'),
      ],
    };
    expect(techniqueCoverage(timeline, plan)).toEqual([
      { technique: 'typewriterTitle', inReference: 2, status: 'recreated' },
      { technique: 'brollImage', inReference: 1, status: 'needsFootage' },
      { technique: 'glitch', inReference: 1, status: 'notYet' },
      { technique: 'screenRecording', inReference: 1, status: 'needsFootage' },
    ]);
  });
});
