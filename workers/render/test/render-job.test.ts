import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RenderResult } from '@replicut/schemas';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ffmpeg, tmp } from './media.js';

const dir = tmp();
const server = Fastify({ bodyLimit: 200 * 1024 * 1024 });
let base: string;
let uploaded: Buffer | null = null;
const steps: string[] = [];

beforeAll(async () => {
  const source = join(dir, 'source.mp4');
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=640x360:r=30:d=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=300:duration=3',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    source,
  ]);
  server.addContentTypeParser('video/mp4', { parseAs: 'buffer' }, (_req, body, done) =>
    done(null, body),
  );
  server.get('/source.mp4', async (_req, reply) =>
    reply.type('video/mp4').send(readFileSync(source)),
  );
  server.put('/upload', async (req) => {
    uploaded = req.body as Buffer;
    return {};
  });
  server.post('/progress', async (req, reply) => {
    steps.push((req.body as { step: string }).step);
    return reply.code(204).send();
  });
  base = await server.listen({ host: '127.0.0.1', port: 0 });
});

afterAll(() => server.close());

const app = () =>
  buildApp({ probeToolchain: async () => ({ ffmpeg: '7', fonts: [] }), stepDelayMs: 0 });

function delivery(src: string) {
  return {
    jobId: '0193aaaa-0000-7000-8000-000000000001',
    generationId: '0193aaaa-0000-7000-8000-000000000002',
    type: 'render',
    attempt: 1,
    progressUrl: `${base}/progress`,
    input: {
      sourceUrl: `${base}/source.mp4`,
      editPlan: {
        version: 1,
        output: { w: 1080, h: 1920, fps: 30 },
        segments: [{ src, in: 0.5, out: 2.5, speed: 1, crop: { mode: 'center', scale: 1 } }],
      },
      faceTrack: [],
      lutUrl: null,
      musicUrl: null,
      captionStyle: null,
      outputUploadUrl: `${base}/upload`,
    },
  };
}

describe('render job', () => {
  it('renders the plan and uploads the MP4 to the session URL', async () => {
    const res = await app().inject({
      method: 'POST',
      url: '/internal/jobs/render',
      payload: delivery('source'),
    });
    expect(res.statusCode).toBe(200);
    const result = RenderResult.parse(res.json());
    expect(result).toMatchObject({ width: 1080, height: 1920 });
    expect(result.durationSec).toBeCloseTo(2, 1);
    expect(uploaded?.length).toBe(result.bytes);
    expect(steps).toEqual(expect.arrayContaining(['downloading', 'cutting', 'uploading']));
  }, 120_000);

  it('rejects a plan that uses the reference as media', async () => {
    const res = await app().inject({
      method: 'POST',
      url: '/internal/jobs/render',
      payload: delivery('reference'),
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'BAD_INPUT', retryable: false });
    expect(res.json().message).toContain('segments.0.src');
  });
});
