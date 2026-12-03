import { execFileSync } from 'node:child_process';
import { FixtureVideoProvider, PromptRegistry } from '@replicut/ai';
import { describe, expect, it } from 'vitest';
import { animatePlates } from '../src/assets.js';

const png = execFileSync('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'color=c=blue:s=72x128',
  '-frames:v',
  '1',
  '-f',
  'image2pipe',
  '-c:v',
  'png',
  '-',
]).toString('base64');
const clip = execFileSync('ffmpeg', [
  '-v',
  'error',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=s=128x228:r=24:d=1',
  '-pix_fmt',
  'yuv420p',
  '-f',
  'mp4',
  '-movflags',
  'frag_keyframe+empty_moov',
  '-',
]);
const plates = Array.from({ length: 5 }, (_, k) => ({
  id: `broll-${k}`,
  kind: 'broll' as const,
  scene: `scene ${k}`,
  pngBase64: png,
}));
const opts = {
  model: 'kling/v4/flash/image-to-video',
  maxClips: 3,
  budgetUsd: 5,
  seconds: 5,
  timeoutMs: 60_000,
  prompts: new PromptRegistry(),
};

describe('animatePlates (image-to-video)', () => {
  it('animates at most maxClips plates, in priority order', async () => {
    const video = new FixtureVideoProvider(async () => clip);
    const { clips, calls } = await animatePlates(video, plates, opts);
    expect([...clips.keys()].sort()).toEqual(['broll-0', 'broll-1', 'broll-2']);
    expect(video.requests.map((r) => r.seconds)).toEqual([5, 5, 5]);
    expect(calls.every((c) => c.ok && c.costUsd === 0.47)).toBe(true);
  }, 30_000);

  it('stops before the budget is spent', async () => {
    const video = new FixtureVideoProvider(async () => clip);
    const { clips } = await animatePlates(video, plates, { ...opts, budgetUsd: 1 });
    expect(clips.size).toBe(2);
  }, 30_000);

  it('drops a reply that is not a video', async () => {
    const video = new FixtureVideoProvider(async () => Buffer.from('not a video'));
    const { clips, calls } = await animatePlates(video, plates.slice(0, 1), opts);
    expect(clips.size).toBe(0);
    expect(calls[0]?.ok).toBe(false);
  }, 30_000);
});
