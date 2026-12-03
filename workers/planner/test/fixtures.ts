import { readFileSync } from 'node:fs';
import type { ContentDNA, ModelRoute, PlanInput, StyleDNA } from '@replicut/schemas';

export const style = JSON.parse(
  readFileSync(
    new URL('../../../packages/schemas/fixtures/valid/style-dna.prd.json', import.meta.url),
    'utf8',
  ),
) as StyleDNA;

const words =
  'business start panna poringala intha moonu mistakes pannatheenga first mistake plan illama start pannrathu second mistake customer kekkama product pannrathu third mistake price kammiya vekkirathu follow pannunga more tips ku'.split(
    ' ',
  );

/** 24 s talking video: a word every 0.45 s with one 1.2 s pause at 9 s, face visible. */
export function content(): ContentDNA {
  const transcript = words.map((w, i) => {
    const s = i * 0.45 + (i >= 20 ? 1.2 : 0);
    return { w, s: Math.round(s * 1000) / 1000, e: Math.round((s + 0.38) * 1000) / 1000 };
  });
  return {
    version: 1,
    durationSec: 24,
    language: 'ta-en',
    transcript,
    shots: [{ s: 0, e: 24 }],
    beats: [
      { beat: 'hook', s: 2.0, e: 5.0, text: 'intha moonu mistakes', score: 0.9 },
      { beat: 'explanation', s: 5.0, e: 20.0, text: '...', score: 0.6 },
      { beat: 'cta', s: 20.0, e: 24.0, text: 'follow pannunga', score: 0.7 },
    ],
    keyPhrases: ['moonu mistakes'],
    silences: [{ s: 9.0, e: 10.2 }],
    faceTrack: [{ t: 0, x: 0.4, y: 0.2, w: 0.2, h: 0.3 }],
  };
}

export const routes: ModelRoute[] = [
  { role: 'reasoning', priority: 1, modelId: 'reason/one' },
  { role: 'reasoning', priority: 2, modelId: 'reason/two' },
  { role: 'vision', priority: 1, modelId: 'vision/one' },
  { role: 'fast', priority: 1, modelId: 'fast/one' },
  { role: 'image', priority: 1, modelId: 'image/one' },
];

export const planInput = (over: Partial<PlanInput> = {}): PlanInput => ({
  styleDna: style,
  contentDna: content(),
  referenceFrameUrls: [],
  sourceFrameUrls: [],
  models: routes,
  captionScript: 'latn',
  judgeStyle: false,
  referenceVideoUrl: null,
  referenceTimeline: null,
  instagramHandle: null,
  subjectMatte: false,
  music: { mode: 'none', track: null, library: [] },
  ...over,
});
