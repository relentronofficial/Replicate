import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { FixtureProvider } from '@replicut/ai';
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  aiCalls,
  aiModels,
  assets,
  createDb,
  generations,
  projects,
  references,
  runMigrations,
  seed,
  styleDnas,
} from '@replicut/db';
import { buildApp as buildPlanner } from '@replicut/planner/app';
import { Dispatcher, JobQueue, Pipeline, httpJobHandler, type JobHandler } from '@replicut/queue';
import { buildApp as buildRender } from '@replicut/render/app';
import {
  planDurationSec,
  type AnalyzeRefResult,
  type AnalyzeSrcResult,
  type ContentDNA,
  type StyleDNA,
} from '@replicut/schemas';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDispatcherApp } from '../src/dispatcher/app.js';
import { stageHooks } from '../src/dispatcher/stages.js';
import { FakeGcsStorage } from '../src/storage/fake-gcs.js';
import { fromGsUri } from '../src/storage/object-storage.js';

/**
 * analyze -> plan -> render through the dispatcher, with recorded analysis results and recorded
 * model replies, and the real planner and renderer (FFmpeg) over HTTP. Roadmap task 12.
 */
const BUCKETS = {
  uploads: 'replicut-uploads',
  assets: 'replicut-assets',
  renders: 'replicut-renders',
};
let pgc: StartedPostgreSqlContainer;
let gcs: StartedTestContainer;
let handle: ReturnType<typeof createDb>;
let storage: FakeGcsStorage;
let planner: FastifyInstance;
let renderer: FastifyInstance;
let callbacks: FastifyInstance;
let urls: { planner: string; render: string; callback: string };
const provider = new FixtureProvider((req) =>
  replies(
    req.model,
    req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n'),
  ),
);
const dir = mkdtempSync(join(tmpdir(), 'replicut-pipeline-'));

const style = JSON.parse(
  readFileSync(
    new URL('../../../packages/schemas/fixtures/valid/style-dna.prd.json', import.meta.url),
    'utf8',
  ),
) as StyleDNA;
// The fixture's LUT path is a placeholder that is not in storage.
if (style.visual !== 'unknown') delete style.visual.lut3d;
const content: ContentDNA = {
  version: 1,
  durationSec: 12,
  language: 'ta-en',
  transcript: 'vanakkam friends innaiku oru tip business start panna mudhal plan venum'
    .split(' ')
    .map((w, i) => ({ w, s: i * 0.8, e: i * 0.8 + 0.6 })),
  shots: [{ s: 0, e: 12 }],
  beats: [
    { beat: 'hook', s: 0, e: 3, text: 'vanakkam friends innaiku', score: 0.9 },
    { beat: 'cta', s: 9, e: 12, text: 'plan venum', score: 0.6 },
  ],
  keyPhrases: ['business'],
  silences: [],
  faceTrack: [],
};
/** The caption pass's "reasoning model": echoes every cue it is given, in lower case. */
function captionReply(prompt: string) {
  const cues = [...prompt.matchAll(/^(\d+\.\d+): (.*)$/gm)].map(([, id, text]) => ({
    id,
    lines: text!.split(' / ').map((l) => l.toLowerCase()),
    highlight: [],
  }));
  return { cues };
}

function replies(model: string, prompt: string) {
  if (model.startsWith('vision')) {
    return {
      content: JSON.stringify({
        captions: 'unknown',
        transitions: [],
        extraEffects: [],
        musicMood: 'upbeat',
      }),
    };
  }
  return { content: JSON.stringify(captionReply(prompt)), costUsd: 0.003 };
}

beforeAll(async () => {
  [pgc, gcs] = await Promise.all([
    new PostgreSqlContainer('postgres:16-alpine').start(),
    new GenericContainer('fsouza/fake-gcs-server:1.52')
      .withCommand(['-scheme=http', '-port=4443', '-backend=memory'])
      .withExposedPorts(4443)
      .withWaitStrategy(Wait.forListeningPorts())
      .start(),
  ]);
  const url = `http://${gcs.getHost()}:${gcs.getMappedPort(4443)}`;
  storage = new FakeGcsStorage({ internalUrl: url, publicUrl: url });
  for (const b of Object.values(BUCKETS)) await storage.ensureBucket(b);
  handle = createDb(pgc.getConnectionUri(), 4);
  await runMigrations(handle.db);
  await seed(handle.db);
  // Replace the seeded model routes with the fixture models.
  await handle.db.delete(aiModels);
  await handle.db.insert(aiModels).values([
    { role: 'vision', priority: 1, modelId: 'vision/one' },
    { role: 'reasoning', priority: 1, modelId: 'reason/one' },
    { role: 'fast', priority: 1, modelId: 'fast/one' },
  ]);

  planner = buildPlanner({ providerFactory: () => provider });
  renderer = buildRender({ probeToolchain: async () => ({ ffmpeg: 'test', fonts: [] }) });
  urls = {
    planner: await planner.listen({ host: '127.0.0.1', port: 0 }),
    render: await renderer.listen({ host: '127.0.0.1', port: 0 }),
    callback: '',
  };
}, 180_000);

afterAll(async () => {
  await Promise.all([planner?.close(), renderer?.close(), callbacks?.close()]);
  await handle?.pool.end();
  await Promise.all([pgc?.stop(), gcs?.stop()]);
});

describe('analyze -> plan -> render', () => {
  it('turns a fixture project into a valid 1080x1920 MP4', async () => {
    // Source clip in the uploads bucket, as an upload would leave it.
    const clip = join(dir, 'source.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=1280x720:r=30:d=12',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=300:duration=12',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      clip,
    ]);
    const sourceRef = { bucket: BUCKETS.uploads, key: `${LOCAL_WORKSPACE_ID}/source.mp4` };
    await storage.put(sourceRef, readFileSync(clip), 'video/mp4');
    const insert = async (kind: 'reference' | 'source', gcsPath: string, sha256: string) =>
      (
        await handle.db
          .insert(assets)
          .values({ workspaceId: LOCAL_WORKSPACE_ID, kind, gcsPath, status: 'ready', sha256 })
          .returning()
      )[0]!;
    const refAsset = await insert(
      'reference',
      `gs://${BUCKETS.uploads}/${LOCAL_WORKSPACE_ID}/ref.mp4`,
      'f'.repeat(64),
    );
    const srcAsset = await insert(
      'source',
      `gs://${sourceRef.bucket}/${sourceRef.key}`,
      'e'.repeat(64),
    );
    const [reference] = await handle.db
      .insert(references)
      .values({ workspaceId: LOCAL_WORKSPACE_ID, assetId: refAsset.id })
      .returning();
    const [project] = await handle.db
      .insert(projects)
      .values({
        workspaceId: LOCAL_WORKSPACE_ID,
        referenceId: reference!.id,
        sourceAssetId: srcAsset.id,
        createdBy: LOCAL_USER_ID,
      })
      .returning();

    // The dispatcher's HTTP side receives the workers' progress reports.
    const queue = new JobQueue(handle.db, { backoffMs: () => 0 });
    const pipeline = new Pipeline(handle.db, queue);
    callbacks = buildDispatcherApp(queue);
    urls.callback = await callbacks.listen({ host: '127.0.0.1', port: 0 });

    const jpeg = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=64x64',
      '-frames:v',
      '1',
      '-f',
      'mjpeg',
      '-',
    ]).toString('base64');
    const analyzeRef: JobHandler = async () =>
      ({
        styleDna: style,
        frames: [{ t: 1, jpegBase64: jpeg }],
        lutCube: null,
      }) satisfies AnalyzeRefResult;
    const analyzeSrc: JobHandler = async () =>
      ({ contentDna: content, frames: [], matteMp4Base64: null }) satisfies AnalyzeSrcResult;
    const http = (workerUrl: string) =>
      httpJobHandler({ workerUrl, callbackUrl: urls.callback, timeoutMs: 120_000 });

    const gen = await pipeline.createGeneration({
      workspaceId: LOCAL_WORKSPACE_ID,
      projectId: project!.id,
    });
    await new Dispatcher(
      queue,
      pipeline,
      {
        analyze_ref: analyzeRef,
        analyze_src: analyzeSrc,
        plan: http(urls.planner),
        render: http(urls.render),
      },
      {
        hooks: stageHooks({
          db: handle.db,
          storage,
          assetsBucket: BUCKETS.assets,
          rendersBucket: BUCKETS.renders,
        }),
      },
    ).drain();

    const [row] = await handle.db.select().from(generations).where(eq(generations.id, gen.id));
    expect(row?.errorCode).toBeNull();
    expect(row?.status).toBe('completed');
    // The plan keeps all 12 s of speech; the model rewrote the caption text (lower case).
    const plan = row!.editPlan!;
    expect(planDurationSec(plan)).toBeGreaterThan(10);
    const cueText = plan.segments.flatMap((s) => (s.caption?.cues ?? []).flatMap((c) => c.lines));
    expect(cueText.length).toBeGreaterThan(0);
    expect(cueText.every((l) => l === l.toLowerCase())).toBe(true);

    // The Reel: an asset in the renders bucket that ffprobe accepts as 1080x1920 H.264.
    const [output] = await handle.db
      .select()
      .from(assets)
      .where(eq(assets.id, row!.outputAssetId!));
    expect(output).toMatchObject({ kind: 'render', status: 'ready', width: 1080, height: 1920 });
    const mp4 = join(dir, 'reel.mp4');
    writeFileSync(
      mp4,
      Buffer.from(await new Response(await storage.read(fromGsUri(output!.gcsPath))).arrayBuffer()),
    );
    const probe = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_streams',
        '-show_format',
        mp4,
      ]).toString(),
    ) as {
      streams: { codec_type: string; codec_name: string; width?: number; height?: number }[];
      format: { duration: string };
    };
    expect(probe.streams.find((s) => s.codec_type === 'video')).toMatchObject({
      codec_name: 'h264',
      width: 1080,
      height: 1920,
    });
    expect(Number(probe.format.duration)).toBeCloseTo(planDurationSec(plan), 0);

    // Vision labels were stored on the StyleDNA, and every model call was logged.
    const [dna] = await handle.db
      .select()
      .from(styleDnas)
      .where(
        eq(
          styleDnas.id,
          (await handle.db.select().from(references).where(eq(references.id, reference!.id)))[0]!
            .styleDnaId!,
        ),
      );
    expect(dna?.judged).toBe(true);
    expect(dna?.data.music !== 'unknown' && dna?.data.music.mood).toBe('upbeat');
    const calls = await handle.db.select().from(aiCalls).where(eq(aiCalls.generationId, gen.id));
    expect(calls.map((c) => c.promptRef).sort()).toEqual(['edit-captions@6', 'style-judge@2']);
  }, 240_000);
});
