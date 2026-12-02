import { planDurationSec, validatePlan, type ContentDNA, type StyleDNA } from '@replicut/schemas';
import { describe, expect, it } from 'vitest';
import {
  PlanImpossible,
  captionCues,
  heuristicPlan,
  keptRanges,
  splitShots,
  wrapWords,
} from '../src/heuristic.js';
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

  it('keeps all the speech of a talking video, whatever the transcript (bug: 32.8 s -> 9 s)', () => {
    // The demo's case: 32.8 s of continuous speech, a weak transcript of 13 words, two pauses.
    const c: ContentDNA = {
      ...content(),
      durationSec: 32.786,
      transcript: Array.from({ length: 13 }, (_, i) => ({
        w: `w${i}`,
        s: 19.8 + i,
        e: 20.3 + i,
      })),
      silences: [
        { s: 7.1, e: 7.7 },
        { s: 15.2, e: 15.66 },
      ],
      beats: [
        { beat: 'hook', s: 19.75, e: 22.02, text: '', score: 0.8 },
        { beat: 'cta', s: 28.35, e: 32.57, text: '', score: 0.7 },
      ],
    };
    const measured: StyleDNA = {
      ...style,
      editing: {
        pace: 'slow',
        avgShotSec: 3.75,
        shotSecP90: 5.8,
        cutsPerMin: 14.36,
        beatSynced: false,
        speedRamps: false,
      },
      effects: [
        { type: 'punchZoom', perMin: 3.19, intensity: 0.209 },
        { type: 'zoomIn', perMin: 5.26, intensity: 0.3 },
        { type: 'zoomOut', perMin: 2.39, intensity: 0.3 },
      ],
      transitions: [{ type: 'cut', share: 1 }],
    };
    const plan = heuristicPlan(measured, c);
    expect(validatePlan(plan, { sourceDurationSec: c.durationSec })).toEqual([]);
    expect(planDurationSec(plan)).toBeGreaterThan(32); // 32.8 s minus the two pauses (frame-rounded)
    const lengths = plan.segments.map((s) => s.out - s.in);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(3.75 + 0.8 + 0.01);
    // Reference style shows: alternating framing on the jump cuts, zooms on several shots.
    expect(new Set(plan.segments.map((s) => s.crop.scale)).size).toBe(2);
    expect(plan.segments.filter((s) => s.effects?.length).length).toBeGreaterThanOrEqual(4);
  });

  it('times captions to the words, one cue per phrase, inside each shot', () => {
    const c = content();
    const plan = heuristicPlan(style, c);
    const cues = plan.segments.flatMap((s) =>
      (s.caption?.cues ?? []).map((q) => ({ ...q, start: s.in, dur: s.out - s.in })),
    );
    // Every spoken word appears in a caption.
    const shown = cues.flatMap((q) => q.lines.join(' ').split(' '));
    expect(shown.length).toBe(c.transcript.length);
    for (const q of cues) {
      expect(q.until).toBeGreaterThan(q.at);
      expect(q.until).toBeLessThanOrEqual(q.dur + 0.001);
      // The cue starts when its first word is spoken.
      const first = c.transcript.find((w) => Math.abs(w.s - (q.start + q.at)) < 0.01);
      expect(first?.w.toUpperCase()).toBe(q.lines[0]!.split(' ')[0]);
    }
  });

  it('refuses a source with under 7 s of usable footage', () => {
    const short = { ...content(), durationSec: 6, transcript: [], silences: [], beats: [] };
    expect(() => heuristicPlan(style, short)).toThrow(PlanImpossible);
  });
});

describe('shots and caption helpers', () => {
  it('ends shots in word gaps near the target length', () => {
    const words = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ w: `w${i}`, s: i, e: i + 0.9 }));
    const shots = splitShots([[0, 8]], words, 2.5);
    for (const [, e] of shots) expect(words.some((w) => w.s < e && w.e > e)).toBe(false);
    expect(shots.at(-1)![1]).toBe(8);
  });

  it('wraps lines at 30 characters and cuts a single overlong word', () => {
    expect(wrapWords(['one', 'two', 'three'], 2)).toEqual(['one two', 'three']);
    expect(wrapWords(['x'.repeat(40)], 2)).toEqual(['x'.repeat(30)]);
  });

  it('starts a new cue after a pause', () => {
    const cues = captionCues(
      [
        { w: 'a', s: 1, e: 1.3 },
        { w: 'b', s: 1.35, e: 1.6 },
        { w: 'c', s: 2.5, e: 2.8 },
      ],
      { in: 1, out: 3, speed: 1 },
      3,
      1,
    );
    expect(cues.map((c) => [c.at, c.lines])).toEqual([
      [0, ['a b']],
      [1.5, ['c']],
    ]);
  });
});
