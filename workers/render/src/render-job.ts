import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { JobDelivery, RenderInput, type RenderResult } from '@replicut/schemas';
import type { FastifyInstance } from 'fastify';
import { render } from './render/render.js';

type Report = (step: string, pct: number) => Promise<void>;

class JobTakenBack extends Error {}

async function download(url: string, path: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(path));
}

function reporter(progressUrl: string): Report {
  return async (step, pct) => {
    const res = await fetch(progressUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ step, pct }),
    });
    if (!res.ok) throw new JobTakenBack();
  };
}

/** Renders one EditPlan: download inputs, FFmpeg, upload the MP4 to the session URL given. */
export async function runRender(input: RenderInput, report: Report): Promise<RenderResult> {
  const dir = await mkdtemp(join(tmpdir(), 'replicut-render-'));
  try {
    await report('downloading', 2);
    const files = {
      source: join(dir, 'source'),
      lut: input.lutUrl ? join(dir, 'look.cube') : null,
      music: input.musicUrl ? join(dir, 'music') : null,
      output: join(dir, 'reel.mp4'),
      matte: input.matteUrl ? join(dir, 'matte.mp4') : null,
      backdrops: {} as Record<string, string>,
      clips: {} as Record<string, string>,
    };
    await download(input.sourceUrl, files.source);
    if (input.matteUrl && files.matte) await download(input.matteUrl, files.matte);
    // Backdrops (only useful with the matte) and B-roll images.
    const plates = [
      ...(files.matte ? (input.editPlan.backgrounds ?? []) : []),
      ...(input.editPlan.broll ?? []),
    ];
    for (const b of plates) {
      const url = input.assetUrls[b.assetId];
      if (!url) continue;
      const path = join(dir, `${b.assetId}.png`);
      await download(url, path);
      files.backdrops[b.assetId] = path;
      // The moving clip, when the plate was animated; the still stays the fallback.
      const clipUrl = b.animated ? input.clipUrls[b.assetId] : undefined;
      if (clipUrl) {
        const clip = join(dir, `${b.assetId}.mp4`);
        try {
          await download(clipUrl, clip);
          files.clips[b.assetId] = clip;
        } catch {
          // Missing clip: play the still with its camera move.
        }
      }
    }
    if (input.lutUrl && files.lut) await download(input.lutUrl, files.lut);
    if (input.musicUrl && files.music) await download(input.musicUrl, files.music);

    await report('cutting', 10);
    let last = 10;
    const info = await render(input.editPlan, input.faceTrack, files, {
      captionStyle: input.captionStyle,
      assetUrls: input.assetUrls,
      onProgress: (pct) => {
        const overall = 10 + Math.round(pct * 0.8);
        if (overall >= last + 10) {
          last = overall;
          void report('encoding', overall).catch(() => {});
        }
      },
    });

    await report('uploading', 92);
    const bytes = await readFile(files.output);
    const put = await fetch(input.outputUploadUrl, {
      method: 'PUT',
      headers: { 'content-type': 'video/mp4' },
      body: bytes,
    });
    if (!put.ok) throw new Error(`upload failed: HTTP ${put.status}`);
    return {
      bytes: bytes.length,
      durationSec: info.durationSec,
      width: info.width,
      height: info.height,
      fps: info.fps,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function registerRenderJob(app: FastifyInstance): void {
  app.post('/internal/jobs/:type', async (req, reply) => {
    const fail = (status: number, code: string, message: string, retryable: boolean) =>
      reply.code(status).send({ code, message: message.slice(0, 500), retryable });
    const delivery = JobDelivery.safeParse(req.body);
    if (
      (req.params as { type?: string }).type !== 'render' ||
      !delivery.success ||
      delivery.data.type !== 'render'
    ) {
      return fail(404, 'UNKNOWN_JOB', 'This worker handles render jobs.', false);
    }
    const input = RenderInput.safeParse(delivery.data.input);
    if (!input.success) {
      // Includes plans that name anything but the source as media (PRD 7.8).
      return fail(
        422,
        'BAD_INPUT',
        input.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        false,
      );
    }
    try {
      return await runRender(input.data, reporter(delivery.data.progressUrl));
    } catch (err) {
      if (err instanceof JobTakenBack)
        return fail(409, 'JOB_NOT_RUNNING', 'Job was taken back.', false);
      req.log.error({ err }, 'render failed');
      return fail(500, 'RENDER_FAILED', String(err), true);
    }
  });
}
