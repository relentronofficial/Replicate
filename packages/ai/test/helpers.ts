import { readFileSync } from 'node:fs';
import type { ContentDNA, ModelRoute, StyleDNA } from '@replicut/schemas';

const fixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(new URL(`../../schemas/fixtures/valid/${name}`, import.meta.url), 'utf8'),
  ) as T;

export const style = fixture<StyleDNA>('style-dna.prd.json');
export const content = fixture<ContentDNA>('content-dna.prd.json');

export const routes: ModelRoute[] = [
  { role: 'fast', priority: 1, modelId: 'fast/one' },
  { role: 'fast', priority: 2, modelId: 'fast/two' },
  { role: 'vision', priority: 1, modelId: 'vision/one' },
  { role: 'reasoning', priority: 1, modelId: 'reason/one' },
];

export class FakeClock {
  t = 1_000_000;
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

export const validLabels = JSON.stringify({
  beats: [{ beat: 'hook', s: 0, e: 4.8, text: 'Business start panna poringala?', score: 0.9 }],
  keyPhrases: ['3 mistakes'],
});
