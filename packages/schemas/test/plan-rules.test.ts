import { describe, expect, it } from 'vitest';
import { captionStyleFor, validatePlan, type EditPlan } from '../src/index.js';

const seg = (s: Partial<EditPlan['segments'][number]> = {}): EditPlan['segments'][number] => ({
  src: 'source',
  in: 0,
  out: 4,
  speed: 1,
  crop: { mode: 'face', scale: 1 },
  ...s,
});
const plan = (segments: EditPlan['segments']): EditPlan => ({
  version: 1,
  output: { w: 1080, h: 1920, fps: 30 },
  segments,
});
const ctx = { sourceDurationSec: 60 };
const good = plan([seg({ in: 0, out: 4 }), seg({ in: 5, out: 9 })]);

describe('validatePlan', () => {
  it('accepts a valid plan', () => {
    expect(validatePlan(good, ctx)).toEqual([]);
  });

  it.each<[string, EditPlan, RegExp]>([
    [
      'outside the source',
      plan([seg({ in: 50, out: 58 }), seg({ in: 58, out: 61 })]),
      /segments\.1: ends at 61 s, after the source/,
    ],
    [
      'overlapping source ranges',
      plan([seg({ in: 0, out: 5 }), seg({ in: 4, out: 9 })]),
      /segments\.1: source range 4-9 s overlaps segments\.0/,
    ],
    [
      'too short in total',
      plan([seg({ in: 0, out: 3 })]),
      /total length 3\.00 s is outside 7-90 s/,
    ],
    [
      'too long in total',
      plan([seg({ in: 0, out: 50 }), seg({ in: 50, out: 95 })]),
      /total length 95\.00 s is outside/,
    ],
    [
      'too short after a crossfade',
      plan([
        seg({ in: 0, out: 3.6, transitionOut: { type: 'fade', dur: 0.4 } }),
        seg({ in: 4, out: 7.6 }),
      ]),
      /total length 6\.80 s/,
    ],
    [
      'a caption cue past the segment',
      plan([
        seg({
          caption: {
            lines: ['a'],
            highlight: [],
            style: 'ref',
            anim: 'pop',
            cues: [{ at: 4.2, until: 4.5, lines: ['a'] }],
          },
        }),
        seg({ in: 5, out: 9 }),
      ]),
      /segments\.0\.caption\.cues\.0: at 4\.2 s is after the segment ends/,
    ],
    [
      'overlapping caption cues',
      plan([
        seg({
          caption: {
            lines: ['a'],
            highlight: [],
            style: 'ref',
            anim: 'pop',
            cues: [
              { at: 0, until: 2, lines: ['a'] },
              { at: 1.5, until: 3, lines: ['b'] },
            ],
          },
        }),
        seg({ in: 5, out: 9 }),
      ]),
      /cues\.1: starts at 1\.5 s, before cue 0 ends/,
    ],
    [
      'a caption cue line past 30 characters',
      plan([
        seg({
          caption: {
            lines: ['a'],
            highlight: [],
            style: 'ref',
            anim: 'pop',
            cues: [{ at: 0, until: 2, lines: ['x'.repeat(31)] }],
          },
        }),
        seg({ in: 5, out: 9 }),
      ]),
      /cues\.0\.lines\.0: 31 characters/,
    ],
    [
      'an effect after the segment ends',
      plan([seg({ effects: [{ type: 'flash', at: 5, intensity: 0.5 }] }), seg({ in: 5, out: 9 })]),
      /segments\.0\.effects\.0: at 5 s is after the segment ends/,
    ],
    [
      'a transition as long as a segment',
      plan([
        seg({ in: 0, out: 6.5, transitionOut: { type: 'whip', dur: 0.5 } }),
        seg({ in: 7, out: 7.5 }),
      ]),
      /segments\.0\.transitionOut: 0\.5 s is not shorter/,
    ],
    [
      'a caption line too long for the safe zone',
      plan([
        seg({
          caption: {
            lines: ['this caption line is far too long to fit'],
            highlight: [],
            style: 'ref',
            anim: 'pop',
          },
        }),
        seg({ in: 5, out: 9 }),
      ]),
      /segments\.0\.caption\.lines\.0: 40 characters/,
    ],
  ])('rejects %s', (_name, p, error) => {
    const errors = validatePlan(p, ctx);
    expect(
      errors.some((e) => error.test(e)),
      errors.join('\n'),
    ).toBe(true);
  });

  it('counts Tamil characters as graphemes', () => {
    const tamil = plan([
      seg({
        caption: {
          lines: ['வணக்கம் நண்பர்களே இன்று ஒரு டிப்ஸ்'],
          highlight: [],
          style: 'ref',
          anim: 'pop',
        },
      }),
      seg({ in: 5, out: 9 }),
    ]);
    expect(validatePlan(tamil, ctx)).toEqual([]); // 33 code points, fewer visible characters
  });
});

describe('captionStyleFor', () => {
  it('maps the reference caption style to a renderer preset', () => {
    expect(
      captionStyleFor({
        enabled: true,
        style: 'kinetic-bold',
        wordsPerLine: 2,
        case: 'upper',
        font: 'Anton',
        position: 'lower-center',
        highlightKeywords: true,
        highlightColor: '#ff0000',
        animation: 'pop',
      }),
    ).toEqual({
      preset: 'kinetic-bold',
      case: 'upper',
      position: 'lower',
      highlightColor: '#ff0000',
      animation: 'pop',
    });
    expect(captionStyleFor({ enabled: false })).toBeNull();
    expect(captionStyleFor('unknown')?.preset).toBe('clean');
  });
});
