import type { EditEvent, ReferenceTimeline } from '@replicut/schemas';
import { validatePlan } from '@replicut/schemas';
import { describe, expect, it } from 'vitest';
import {
  referenceBrief,
  referenceTitleFor,
  titleCountFromReference,
  titleStyleFrom,
} from '../src/director.js';
import { heuristicPlan } from '../src/heuristic.js';
import { decorate } from '../src/motion.js';
import { content, style } from './fixtures.js';

const ev = (over: Partial<EditEvent>): EditEvent => ({
  at: 0,
  until: 1,
  layer: 'text',
  technique: 'typewriterTitle',
  description: 'title',
  text: null,
  position: null,
  animation: null,
  colors: [],
  font: null,
  trigger: null,
  assetPrompt: null,
  needsUserFootage: false,
  ...over,
});

/** Shaped like the user's reference: typewriter and glow titles, a stamp, sparks, a follow card. */
const timeline: ReferenceTimeline = {
  summary: 'Talking head with heavy motion graphics.',
  events: [
    ev({
      at: 0.5,
      until: 2,
      text: 'CUSTOMER DATA',
      colors: ['#ffffff', '#00e5ff'],
      position: 'lower',
    }),
    ev({ at: 3, until: 6, layer: 'background', technique: 'backgroundReplace' }),
    ev({ at: 4, until: 5, technique: 'glowTitle', text: 'LEADS', colors: ['#ffffff', '#b44dff'] }),
    ev({
      at: 14,
      until: 16,
      technique: 'typewriterTitle',
      text: 'BARDEEN',
      colors: ['#a64dff'],
      position: 'bottom',
    }),
    ev({
      at: 27,
      until: 32,
      layer: 'graphic',
      technique: 'stamp',
      text: 'DISCLAIMER',
      colors: ['#d81f26'],
    }),
    ev({ at: 27, until: 32, layer: 'graphic', technique: 'particles', colors: ['#ff8a2a'] }),
    ev({ at: 33, until: 37, layer: 'graphic', technique: 'ctaFollow', trigger: 'call to action' }),
  ],
};

describe('edit director (reference timeline to plan)', () => {
  it('briefs the model with numbered text and graphic events only', () => {
    const brief = referenceBrief(timeline);
    expect(brief).toContain('#0 [0.5-2.0 s, 1%] typewriterTitle "CUSTOMER DATA"');
    expect(brief).toContain('#4 [27.0-32.0 s, 73%] stamp "DISCLAIMER"');
    // Backgrounds are briefed (engine 3); cuts and colour are not.
    expect(brief).toMatch(/#\d+ \[[\d.]+-[\d.]+ s, \d+%\] backgroundReplace/);
    expect(brief).not.toContain('particles');
    expect(referenceBrief(null)).toBe('(no reference timeline)');
  });

  it('copies the title density of the reference', () => {
    // 3 titles in 37 s -> about 2 in 25 s.
    expect(titleCountFromReference(timeline, 25)).toBe(2);
    expect(titleCountFromReference({ summary: 's', events: [] }, 25)).toBe(0);
  });

  it('copies motion, colours and position from the reference title', () => {
    expect(titleStyleFrom(timeline.events[0]!, '#f4c542')).toEqual({
      animation: 'typewriter',
      look: 'glow',
      color: '#00e5ff',
      position: 'lower',
    });
    expect(titleStyleFrom(timeline.events[2]!, '#f4c542')).toMatchObject({
      animation: 'flicker',
      color: '#b44dff',
    });
    // The model's ref wins; without one, reference titles are used in turn.
    expect(referenceTitleFor(timeline, 2, 0)?.text).toBe('LEADS');
    expect(referenceTitleFor(timeline, undefined, 1)?.text).toBe('LEADS');
    expect(referenceTitleFor(timeline, 4, 0)?.text).toBe('CUSTOMER DATA'); // a stamp is no title
  });

  it('puts text-behind-subject titles high and behind the speaker', () => {
    const e = ev({ technique: 'textBehindSubject', text: 'GROWTH', colors: ['#ff3366'] });
    expect(titleStyleFrom(e, '#f4c542')).toMatchObject({ behind: true, position: 'upper' });
    expect(titleStyleFrom(ev({}), '#f4c542')).not.toHaveProperty('behind');
  });

  it('recreates titles, the stamp, sparks and the follow card, and drops running captions', () => {
    const c = content();
    const base = heuristicPlan(style, c);
    const cues = base.segments.flatMap((s, i) =>
      (s.caption?.cues ?? []).map((_, k) => `${i}.${k}`),
    );
    expect(cues.length).toBeGreaterThan(3);
    const plan = decorate(
      base,
      style,
      c,
      [
        { id: cues[0]!, text: 'BUSINESS', accent: 'START', ref: 0 },
        { id: cues[cues.length - 2]!, text: 'MISTAKES', ref: 2 },
      ],
      {
        timeline,
        stamps: [{ id: cues[Math.floor(cues.length / 2)]!, text: 'WARNING', ref: 4 }],
        handle: 'my.handle',
      },
    );
    expect(validatePlan(plan, { sourceDurationSec: c.durationSec })).toEqual([]);
    const byType = (t: string) => (plan.overlays ?? []).filter((o) => o.type === t);
    expect(byType('title')).toEqual([
      expect.objectContaining({
        text: 'BUSINESS',
        accent: 'START',
        animation: 'typewriter',
        color: '#00e5ff',
      }),
      expect.objectContaining({ text: 'MISTAKES', animation: 'flicker', color: '#b44dff' }),
    ]);
    expect(byType('stamp')).toEqual([
      expect.objectContaining({ text: 'WARNING', color: '#d81f26' }),
    ]);
    expect(byType('particles')).toEqual([expect.objectContaining({ color: '#ff8a2a' })]);
    expect(byType('follow')).toEqual([expect.objectContaining({ handle: 'my.handle' })]);
    // The reference has no running subtitles, so neither does the Reel.
    expect(plan.segments.some((s) => s.caption)).toBe(false);
    // Typing under the typewriter title, a boom on the stamp, a click on Follow.
    const kinds = (plan.sfx ?? []).map((x) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(['typing', 'boom', 'click']));
  });

  it('shows no follow card without a handle', () => {
    const c = content();
    const plan = decorate(heuristicPlan(style, c), style, c, [], { timeline, handle: null });
    expect((plan.overlays ?? []).some((o) => o.type === 'follow')).toBe(false);
  });
});
