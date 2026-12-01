import type { ContentDNA } from '@replicut/schemas';
import { describe, expect, it } from 'vitest';
import {
  AiService,
  FixtureProvider,
  ModelRouter,
  PromptRegistry,
  applyJudgement,
  beatErrors,
  heuristicBeats,
  judgeStyle,
  labelContent,
  transcriptLines,
} from '../src/index.js';
import { content, routes, style, validLabels } from './helpers.js';

describe('applyJudgement', () => {
  it('fills judged fields and keeps measured numbers', () => {
    const merged = applyJudgement(style, {
      captions: { enabled: false },
      transitions: [
        { type: 'fade', share: 0.4 },
        { type: 'cut', share: 0.6 },
      ],
      extraEffects: [
        { type: 'motionBlur', perMin: 2, intensity: 0.5 },
        { type: 'shake', perMin: 9, intensity: 1 },
      ],
      musicMood: 'calm',
    });
    expect(merged.captions).toEqual({ enabled: false });
    expect(merged.editing).toEqual(style.editing);
    expect(merged.visual).toEqual(style.visual);
    const effects = merged.effects === 'unknown' ? [] : merged.effects;
    expect(effects.find((e) => e.type === 'shake')).toEqual({
      type: 'shake',
      perMin: 2,
      intensity: 0.3,
    }); // measured wins
    expect(effects.map((e) => e.type)).toContain('motionBlur');
    expect(merged.music !== 'unknown' && merged.music.mood).toBe('calm');
  });

  it('ignores transition shares that add up to more than 1', () => {
    const merged = applyJudgement(style, {
      captions: 'unknown',
      transitions: [
        { type: 'fade', share: 0.9 },
        { type: 'cut', share: 0.9 },
      ],
      extraEffects: [],
      musicMood: null,
    });
    expect(merged.transitions).toEqual(style.transitions);
  });
});

describe('judgeStyle', () => {
  it('sends only measured numbers, the schema and data: images', async () => {
    const provider = new FixtureProvider([
      {
        content: JSON.stringify({
          captions: 'unknown',
          transitions: [],
          extraEffects: [],
          musicMood: 'hype',
        }),
      },
    ]);
    const ai = new AiService({
      provider,
      router: new ModelRouter(routes),
      prompts: new PromptRegistry(),
    });
    const frame = 'data:image/jpeg;base64,/9j/4AAQ';
    await judgeStyle(ai, style, [frame, frame]);
    const user = provider.requests[0]!.messages[1]!;
    expect(Array.isArray(user.content)).toBe(true);
    const parts = user.content as { type: string; image_url?: { url: string } }[];
    expect(parts.filter((p) => p.type === 'image_url').map((p) => p.image_url?.url)).toEqual([
      frame,
      frame,
    ]);
  });
});

describe('no user PII in model requests', () => {
  it('sends transcript, timings and schema only', async () => {
    const provider = new FixtureProvider([{ content: validLabels }]);
    const ai = new AiService({
      provider,
      router: new ModelRouter(routes),
      prompts: new PromptRegistry(),
    });
    await labelContent(ai, content);
    const payload = JSON.stringify(provider.requests);
    expect(payload).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i); // ids
    expect(payload).not.toMatch(/gs:\/\/|https?:\/\/(?!json-schema\.org)/); // storage paths, URLs
    expect(payload).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/); // emails
    expect(payload).toContain('business'); // the transcript is there
    expect(Object.keys(provider.requests[0]!).sort()).toEqual([
      'jsonSchema',
      'messages',
      'model',
      'temperature',
      'timeoutMs',
    ]);
  });
});

describe('transcript and beats helpers', () => {
  const dna: ContentDNA = {
    ...content,
    durationSec: 10,
    transcript: [
      { w: 'vanakkam', s: 0.1, e: 0.6 },
      { w: 'friends', s: 0.7, e: 1.1 },
      { w: 'innaiku', s: 2.5, e: 3.0 },
    ],
  };

  it('groups words into timed lines at pauses', () => {
    expect(transcriptLines(dna)).toBe('[0.10-1.10] vanakkam friends\n[2.50-3.00] innaiku');
  });

  it('finds beats outside the video or overlapping', () => {
    expect(
      beatErrors(
        [
          { beat: 'hook', s: 0, e: 4, text: '', score: 1 },
          { beat: 'cta', s: 3, e: 12, text: '', score: 1 },
        ],
        10,
      ),
    ).toHaveLength(2);
  });

  it('labels hook, explanation and cta by position without a model', () => {
    const labelled = heuristicBeats(dna);
    expect(labelled.beats.map((b) => [b.beat, b.s, b.e])).toEqual([
      ['hook', 0, 1.5],
      ['explanation', 1.5, 8.5],
      ['cta', 8.5, 10],
    ]);
    expect(labelled.beats[0]!.text).toBe('vanakkam friends');
  });
});
