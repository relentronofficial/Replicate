import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  EFFECT_TYPES,
  TRANSITION_TYPES,
  type CaptionStyle,
  type EditPlan,
  type EffectType,
  type TransitionType,
} from '@replicut/schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_CAPTION_STYLE,
  PRESETS,
  SAFE_BOTTOM,
  SAFE_TOP,
  buildAss,
  layout,
} from '../src/render/captions.js';
import { EFFECTS, TRANSITIONS } from '../src/render/effects.js';
import { render } from '../src/render/render.js';
import { ffmpeg, tmp } from './media.js';

const dir = tmp();
const APPROVED = join(import.meta.dirname, 'snapshots');
const UPDATE = process.env['UPDATE_SNAPSHOTS'] === '1';
let pattern: string;
let black: string;

beforeAll(() => {
  pattern = join(dir, 'pattern.mp4');
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=1280x720:r=30:d=2.5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=300:duration=2.5',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    pattern,
  ]);
  black = join(dir, 'black.mp4');
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=1080x1920:r=30:d=2',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    black,
  ]);
});

const segment = (s: Partial<EditPlan['segments'][number]>): EditPlan['segments'][number] => ({
  src: 'source',
  in: 0,
  out: 2,
  speed: 1,
  crop: { mode: 'center', scale: 1 },
  ...s,
});
const plan = (segments: EditPlan['segments']): EditPlan => ({
  version: 1,
  output: { w: 1080, h: 1920, fps: 30 },
  segments,
});

/** Renders a plan and grabs one frame at `at` seconds, scaled for the snapshot. */
async function frameAt(
  name: string,
  p: EditPlan,
  at: number,
  source = pattern,
  captionStyle: CaptionStyle | null = null,
  size = '216:384',
) {
  const out = join(dir, `${name}.mp4`);
  await render(p, [], { source, lut: null, music: null, output: out }, { captionStyle });
  const png = join(dir, `${name}.png`);
  ffmpeg(['-ss', String(at), '-i', out, '-frames:v', '1', '-vf', `scale=${size}:flags=area`, png]);
  return { png, out };
}

function ssim(a: string, b: string): number {
  const log = execFileSync('sh', [
    '-c',
    `ffmpeg -hide_banner -i '${a}' -i '${b}' -lavfi ssim -f null - 2>&1`,
  ]).toString();
  const m = /All:([\d.]+)/.exec(log);
  if (!m?.[1]) throw new Error(`no SSIM in: ${log.slice(-300)}`);
  return Number(m[1]);
}

/** Compares with the approved frame (SSIM >= 0.98); writes it when missing or UPDATE_SNAPSHOTS=1. */
function expectSnapshot(png: string, name: string): void {
  const approved = join(APPROVED, `${name}.png`);
  if (UPDATE || !existsSync(approved)) {
    copyFileSync(png, approved);
    if (!UPDATE)
      throw new Error(`no approved snapshot ${name}.png; wrote one, review and commit it`);
    return;
  }
  expect(ssim(png, approved), name).toBeGreaterThanOrEqual(0.98);
}

describe('registry', () => {
  it('implements every effect and transition type in @replicut/schemas', () => {
    expect(Object.keys(EFFECTS).sort()).toEqual([...EFFECT_TYPES].sort());
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...TRANSITION_TYPES].sort());
    expect(EFFECT_TYPES.length + TRANSITION_TYPES.length).toBeGreaterThanOrEqual(12);
  });
});

describe('effect snapshots', () => {
  it.each([...EFFECT_TYPES])(
    '%s',
    async (type: EffectType) => {
      const { png } = await frameAt(
        `effect-${type}`,
        plan([segment({ effects: [{ type, at: 0.5, intensity: 0.8 }] })]),
        0.6,
      );
      expectSnapshot(png, `effect-${type}`);
    },
    60_000,
  );
});

describe('transition snapshots', () => {
  it.each([...TRANSITION_TYPES])(
    '%s',
    async (type: TransitionType) => {
      const p = plan([
        segment({ in: 0, out: 1, transitionOut: { type, dur: 0.4 } }),
        segment({ in: 1.2, out: 2.2 }),
      ]);
      const { png } = await frameAt(`transition-${type}`, p, 0.8);
      expectSnapshot(png, `transition-${type}`);
    },
    60_000,
  );
});

const CAPTIONS: [string, string[], string[], CaptionStyle][] = [
  [
    'kinetic-bold',
    ['BUSINESS START', 'PANNA PORINGALA?'],
    ['START'],
    { ...DEFAULT_CAPTION_STYLE, preset: 'kinetic-bold', case: 'upper' },
  ],
  [
    'clean',
    ['Business start panna', 'poringala?'],
    ['start'],
    { ...DEFAULT_CAPTION_STYLE, preset: 'clean' },
  ],
  [
    'boxed',
    ['3 mistakes to avoid'],
    ['mistakes'],
    { ...DEFAULT_CAPTION_STYLE, preset: 'boxed', position: 'center' },
  ],
  [
    'subtle',
    ['follow for more'],
    [],
    { ...DEFAULT_CAPTION_STYLE, preset: 'subtle', case: 'title' },
  ],
  [
    'tamil',
    ['வணக்கம் நண்பர்களே', 'இன்று ஒரு டிப்ஸ்'],
    ['டிப்ஸ்'],
    { ...DEFAULT_CAPTION_STYLE, preset: 'clean' },
  ],
  [
    'mixed',
    ['Business start', 'பண்ணுங்க!'],
    ['start'],
    { ...DEFAULT_CAPTION_STYLE, preset: 'kinetic-bold' },
  ],
];

describe('caption snapshots', () => {
  it.each(CAPTIONS)(
    '%s',
    async (name, lines, highlight, style) => {
      const p = plan([segment({ caption: { lines, highlight, style: 'ref', anim: 'pop' } })]);
      const { png } = await frameAt(`caption-${name}`, p, 1.0, pattern, style);
      expectSnapshot(png, `caption-${name}`);
    },
    60_000,
  );
});

describe('caption safe zone', () => {
  it.each(['lower', 'center', 'upper'] as const)(
    'layout keeps %s captions out of the top 220 / bottom 380 px',
    (position) => {
      for (const preset of Object.keys(PRESETS) as CaptionStyle['preset'][]) {
        for (const lines of [1, 2, 3, 8]) {
          const { box } = layout(lines, { ...DEFAULT_CAPTION_STYLE, preset, position });
          expect(box.top).toBeGreaterThanOrEqual(SAFE_TOP);
          expect(box.bottom).toBeLessThanOrEqual(1920 - SAFE_BOTTOM);
        }
      }
    },
  );

  it.each(['lower', 'center', 'upper'] as const)(
    'no caption pixels in the protected zones (%s, 3 lines)',
    async (position) => {
      const p = plan([
        segment({
          caption: {
            lines: ['A LONG FIRST CAPTION LINE', 'SECOND LINE HERE', 'வணக்கம் நண்பர்களே'],
            highlight: [],
            style: 'ref',
            anim: 'none',
          },
        }),
      ]);
      const { out } = await frameAt(
        `safe-${position}`,
        p,
        1.0,
        black,
        { ...DEFAULT_CAPTION_STYLE, preset: 'kinetic-bold', position, animation: 'none' },
        '1080:1920',
      );
      const raw = execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-ss',
          '1',
          '-i',
          out,
          '-frames:v',
          '1',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'gray',
          '-',
        ],
        { maxBuffer: 1 << 24 },
      );
      const rowHasText = (y: number) => raw.subarray(y * 1080, (y + 1) * 1080).some((v) => v > 60);
      const textRows = Array.from({ length: 1920 }, (_, y) => y).filter(rowHasText);
      expect(textRows.length).toBeGreaterThan(0);
      expect(Math.min(...textRows)).toBeGreaterThanOrEqual(SAFE_TOP);
      expect(Math.max(...textRows)).toBeLessThan(1920 - SAFE_BOTTOM);
    },
    60_000,
  );
});

describe('timed caption cues', () => {
  it('shows each cue only while its words are spoken, clipped to the segment', () => {
    const p = plan([
      segment({
        caption: {
          lines: ['VANAKKAM'],
          highlight: [],
          style: 'ref',
          anim: 'pop',
          cues: [
            { at: 0.2, until: 0.9, lines: ['VANAKKAM'] },
            { at: 1.0, until: 9, lines: ['LEADS'], highlight: ['LEADS'] },
          ],
        },
      }),
    ]);
    const ass = buildAss(p, [10], [12], DEFAULT_CAPTION_STYLE)!;
    const dialogue = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(dialogue).toHaveLength(2);
    expect(dialogue[0]).toMatch(/^Dialogue: 0,0:00:10\.20,0:00:10\.90,.*VANAKKAM$/);
    expect(dialogue[1]).toMatch(/^Dialogue: 0,0:00:11\.00,0:00:12\.00,/);
    expect(dialogue[1]).toContain('{\\c&H42C5F4&}LEADS');
  });
});

describe('word-by-word captions', () => {
  it('lights up each word while it is spoken', () => {
    const p = plan([
      segment({
        caption: {
          lines: ['LEADS VANGA'],
          highlight: [],
          style: 'ref',
          anim: 'pop',
          cues: [
            {
              at: 0.5,
              until: 1.6,
              lines: ['LEADS VANGA'],
              words: [
                { w: 'LEADS', at: 0.6 },
                { w: 'VANGA', at: 1.1 },
              ],
            },
          ],
        },
      }),
    ]);
    const ass = buildAss(p, [0], [3], DEFAULT_CAPTION_STYLE)!;
    const dialogue = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(dialogue.map((d) => d.split(',').slice(1, 3).join('-'))).toEqual([
      '0:00:00.60-0:00:01.10',
      '0:00:01.10-0:00:01.60',
      '0:00:00.50-0:00:00.60',
    ]);
    expect(dialogue[0]).toContain('\\fscx112\\fscy112}LEADS');
    expect(dialogue[1]).toContain('\\fscx112\\fscy112}VANGA');
    expect(dialogue[1]).not.toContain('\\fscx70'); // only the first word animates in
  });
});
