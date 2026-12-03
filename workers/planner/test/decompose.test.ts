import { FixtureProvider, AiService, ModelRouter, PromptRegistry } from '@replicut/ai';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decompose, sceneCuts } from '../src/decompose.js';

const dir = mkdtempSync(join(tmpdir(), 'decompose-test-'));
const video = join(dir, 'ref.mp4');
let server: Server;
let url = '';

beforeAll(async () => {
  // 4 s: red for 2 s, then blue (one scene cut at 2 s), with a tone.
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=360x640:r=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'color=blue:s=360x640:r=30:d=2',
    '-f',
    'lavfi',
    '-i',
    'sine=f=440:d=4',
    '-filter_complex',
    '[0][1]concat=n=2:v=1:a=0[v]',
    '-map',
    '[v]',
    '-map',
    '2:a',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    video,
  ]);
  server = createServer((_req, res) => res.end(readFileSync(video)));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/ref.mp4`;
});
afterAll(() => server.close());

describe('reference decomposition (engine 1)', () => {
  it('measures scene cuts', async () => {
    const cuts = await sceneCuts(video);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]).toBeCloseTo(2, 1);
  });

  it('sends the whole reference as video to the video model and snaps times to cuts', async () => {
    const provider = new FixtureProvider(() => ({
      content: JSON.stringify({
        summary: 'Two colour cards.',
        events: [
          {
            at: 2.1,
            until: 4,
            layer: 'background',
            technique: 'backgroundReplace',
            description: 'background turns blue',
            text: null,
            position: 'full',
            animation: null,
            colors: ['#0000ff'],
            font: null,
            trigger: 'second point',
            assetPrompt: 'plain blue backdrop',
            needsUserFootage: false,
          },
        ],
      }),
      costUsd: 0.05,
    }));
    const ai = new AiService({
      provider,
      router: new ModelRouter([{ role: 'video', priority: 1, modelId: 'video/one' }]),
      prompts: new PromptRegistry(),
    });
    const timeline = await decompose(ai, url);
    expect(timeline.events[0]?.at).toBeCloseTo(2, 1);
    const [request] = provider.requests;
    expect(request?.model).toBe('video/one');
    const parts = request?.messages[1]?.content;
    expect(
      Array.isArray(parts) &&
        parts.some(
          (p) => p.type === 'video_url' && p.video_url.url.startsWith('data:video/mp4;base64,'),
        ),
    ).toBe(true);
    // The prompt carries the measured length and cuts.
    const text = Array.isArray(parts) && parts[0]?.type === 'text' ? parts[0].text : '';
    expect(JSON.stringify(request?.messages)).toMatch(/video length 4\.0\d s/);
    expect(text).toContain('Watch the whole Reel');
  });

  it('keeps a long-winded, unsorted reply: trims the prose and sorts the events', async () => {
    const event = (at: number, technique: string) => ({
      at,
      until: at + 1,
      layer: 'text',
      technique,
      description: 'd'.repeat(900),
      text: null,
      position: null,
      animation: null,
      colors: [],
      font: null,
      trigger: null,
      assetPrompt: null,
      needsUserFootage: false,
    });
    const provider = new FixtureProvider(() => ({
      content: JSON.stringify({
        summary: 's'.repeat(3000),
        events: [event(3, 'glowTitle'), event(0.5, 'typewriterTitle')],
      }),
    }));
    const ai = new AiService({
      provider,
      router: new ModelRouter([{ role: 'video', priority: 1, modelId: 'video/one' }]),
      prompts: new PromptRegistry(),
    });
    const timeline = await decompose(ai, url);
    expect(provider.requests).toHaveLength(1); // no retry
    expect(timeline.summary).toHaveLength(1500);
    expect(timeline.events.map((e) => e.technique)).toEqual(['typewriterTitle', 'glowTitle']);
    expect(timeline.events[0]?.description).toHaveLength(400);
  });

  it('keeps the music description and drops a half-named song', async () => {
    const reply = (music: unknown) =>
      new FixtureProvider(() => ({
        content: JSON.stringify({
          summary: 's',
          events: [
            {
              at: 0.5,
              until: 1,
              layer: 'audio',
              technique: 'sfx',
              description: 'pop',
              text: null,
              position: null,
              animation: null,
              colors: [],
              font: null,
              trigger: null,
              assetPrompt: null,
              needsUserFootage: false,
            },
          ],
          music,
        }),
      }));
    const run = async (music: unknown) =>
      decompose(
        new AiService({
          provider: reply(music),
          router: new ModelRouter([{ role: 'video', priority: 1, modelId: 'video/one' }]),
          prompts: new PromptRegistry(),
        }),
        url,
      );
    const full = await run({ style: 'm'.repeat(900), title: 'Song', artist: 'Band' });
    expect(full.music).toEqual({ style: 'm'.repeat(400), title: 'Song', artist: 'Band' });
    const half = await run({ style: 'lo-fi piano', title: 'Song', artist: null });
    expect(half.music).toEqual({ style: 'lo-fi piano', title: null, artist: null });
    expect((await run(null)).music).toBeNull();
  }, 60_000);
});
