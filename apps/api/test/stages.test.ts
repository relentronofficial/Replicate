import { readFileSync } from 'node:fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  aiCalls,
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  assets,
  contentDnas,
  createDb,
  generations,
  musicTracks,
  projects,
  references,
  runMigrations,
  seed,
  styleDnas,
} from '@replicut/db';
import { Dispatcher, JobQueue, Pipeline, type JobHandler } from '@replicut/queue';
import {
  PlanInput,
  type AnalyzeRefResult,
  type AnalyzeSrcResult,
  type ContentDNA,
  type EditPlan,
  type PlanResult,
  type ReferenceTimeline,
  type StyleDNA,
} from '@replicut/schemas';
import { eq } from 'drizzle-orm';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planMusicInput, recordAiCalls, stageHooks } from '../src/dispatcher/stages.js';
import { fromGsUri } from '../src/storage/object-storage.js';
import { FakeGcsStorage } from '../src/storage/fake-gcs.js';

const ASSETS = 'replicut-assets';
let pgc: StartedPostgreSqlContainer;
let gcs: StartedTestContainer;
let handle: ReturnType<typeof createDb>;
let storage: FakeGcsStorage;
let pipeline: Pipeline;
let queue: JobQueue;

const styleFixture = JSON.parse(
  readFileSync(
    new URL('../../../packages/schemas/fixtures/valid/style-dna.prd.json', import.meta.url),
    'utf8',
  ),
) as StyleDNA;
const contentFixture = JSON.parse(
  readFileSync(
    new URL('../../../packages/schemas/fixtures/valid/content-dna.prd.json', import.meta.url),
    'utf8',
  ),
) as ContentDNA;
const tinyJpeg = Buffer.from('ffd8ffe000104a46494600', 'hex').toString('base64');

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
  await storage.ensureBucket(ASSETS);
  handle = createDb(pgc.getConnectionUri(), 4);
  await runMigrations(handle.db);
  await seed(handle.db);
  queue = new JobQueue(handle.db, { backoffMs: () => 0 });
  pipeline = new Pipeline(handle.db, queue);
});

afterAll(async () => {
  await handle?.pool.end();
  await Promise.all([pgc?.stop(), gcs?.stop()]);
});

async function project(referenceSha: string) {
  const asset = async (kind: 'reference' | 'source', sha256: string) =>
    (
      await handle.db
        .insert(assets)
        .values({
          workspaceId: LOCAL_WORKSPACE_ID,
          kind,
          gcsPath: `gs://replicut-uploads/${kind}-${sha256}.mp4`,
          status: 'ready',
          sha256,
        })
        .returning()
    )[0]!;
  const ref = await asset('reference', referenceSha);
  const [reference] = await handle.db
    .insert(references)
    .values({ workspaceId: LOCAL_WORKSPACE_ID, assetId: ref.id })
    .returning();
  const [p] = await handle.db
    .insert(projects)
    .values({
      workspaceId: LOCAL_WORKSPACE_ID,
      referenceId: reference!.id,
      sourceAssetId: (await asset('source', 'src')).id,
      createdBy: LOCAL_USER_ID,
    })
    .returning();
  return { projectId: p!.id, referenceId: reference!.id };
}

const ok: JobHandler = async () => ({});
const deps = () => ({
  db: handle.db,
  storage,
  assetsBucket: ASSETS,
  rendersBucket: 'replicut-renders',
});

const analyzeSrcOk: JobHandler = async () => {
  const result: AnalyzeSrcResult = { contentDna: contentFixture, frames: [], matteMp4Base64: null };
  return result;
};

function dispatcher(analyzeRef: JobHandler, analyzeSrc: JobHandler = analyzeSrcOk) {
  return new Dispatcher(
    queue,
    pipeline,
    { analyze_ref: analyzeRef, analyze_src: analyzeSrc, plan: ok, render: ok },
    {
      hooks: {
        analyze_ref: stageHooks(deps()).analyze_ref,
        analyze_src: stageHooks(deps()).analyze_src,
      },
    },
  );
}

describe('analyze_ref stage', () => {
  it('stores StyleDNA, frames and LUT once per fingerprint, then reuses it', async () => {
    const inputs: Record<string, unknown>[] = [];
    const analyzeRef: JobHandler = async (_job, _report, input) => {
      inputs.push(input);
      const result: AnalyzeRefResult = {
        styleDna: styleFixture,
        frames: [
          { t: 0.5, jpegBase64: tinyJpeg },
          { t: 1.5, jpegBase64: tinyJpeg },
        ],
        lutCube: 'LUT_3D_SIZE 2\n0 0 0\n',
      };
      return result;
    };
    const sha = 'a'.repeat(64);
    const first = await project(sha);
    const second = await project(sha); // same reference file uploaded again

    for (const p of [first, second]) {
      const gen = await pipeline.createGeneration({
        workspaceId: LOCAL_WORKSPACE_ID,
        projectId: p.projectId,
      });
      await dispatcher(analyzeRef).drain();
      const [row] = await handle.db.select().from(generations).where(eq(generations.id, gen.id));
      expect(row?.status).toBe('completed');
    }

    expect(inputs).toHaveLength(1); // cache hit: the second generation made no analysis
    expect(String(inputs[0]?.['mediaUrl'])).toContain('reference-');
    const stored = await handle.db.select().from(styleDnas).where(eq(styleDnas.fingerprint, sha));
    expect(stored).toHaveLength(1);
    const dna = stored[0]!;
    expect(dna.frames.map((f) => f.t)).toEqual([0.5, 1.5]);
    const frameBytes = await new Response(
      await storage.read(fromGsUri(dna.frames[0]!.gcsPath)),
    ).arrayBuffer();
    expect(Buffer.from(frameBytes).toString('base64')).toBe(tinyJpeg);
    expect(dna.data.visual !== 'unknown' && dna.data.visual.lut3d).toBe(
      `gs://${ASSETS}/luts/${dna.id}.cube`,
    );

    for (const p of [first, second]) {
      const [ref] = await handle.db
        .select()
        .from(references)
        .where(eq(references.id, p.referenceId));
      expect(ref?.styleDnaId).toBe(dna.id);
    }
  });

  it('fails the generation without retrying when the worker returns a malformed result', async () => {
    let calls = 0;
    const p = await project('b'.repeat(64));
    const gen = await pipeline.createGeneration({
      workspaceId: LOCAL_WORKSPACE_ID,
      projectId: p.projectId,
    });
    await dispatcher(async () => {
      calls++;
      return { styleDna: { version: 2 } };
    }).drain();
    const [row] = await handle.db.select().from(generations).where(eq(generations.id, gen.id));
    expect(row).toMatchObject({ status: 'failed', errorCode: 'BAD_RESULT' });
    expect(calls).toBe(1);
  });
});

describe('analyze_src stage', () => {
  it('stores one ContentDNA per source asset and reuses it for later versions', async () => {
    let calls = 0;
    const analyzeSrc: JobHandler = async (_job, _report, input) => {
      calls++;
      expect(String(input['mediaUrl'])).toContain('source-');
      const result: AnalyzeSrcResult = {
        contentDna: contentFixture,
        frames: [{ t: 1, jpegBase64: tinyJpeg }],
        matteMp4Base64: Buffer.from('matte').toString('base64'),
      };
      return result;
    };
    const p = await project('c'.repeat(64));
    for (let v = 0; v < 2; v++) {
      await pipeline.createGeneration({ workspaceId: LOCAL_WORKSPACE_ID, projectId: p.projectId });
      await dispatcher(
        async () => ({ styleDna: styleFixture, frames: [], lutCube: null }),
        analyzeSrc,
      ).drain();
    }
    expect(calls).toBe(1);
    const [proj] = await handle.db.select().from(projects).where(eq(projects.id, p.projectId));
    const rows = await handle.db
      .select()
      .from(contentDnas)
      .where(eq(contentDnas.assetId, proj!.sourceAssetId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.data).toEqual(contentFixture);
    expect(rows[0]!.frames).toHaveLength(1);
    // Engine 3: the subject matte is stored beside the ContentDNA.
    expect(rows[0]!.matteChecked).toBe(true);
    expect(rows[0]!.mattePath).toMatch(/^gs:\/\/.+\/mattes\/.+\.mp4$/);
    expect(await storage.size(fromGsUri(rows[0]!.mattePath!))).toBe(5);
  });

  it('analyses a source from before engine 3 once more, for its matte only', async () => {
    let calls = 0;
    const p = await project('d'.repeat(64));
    const [proj] = await handle.db.select().from(projects).where(eq(projects.id, p.projectId));
    const labelled = { ...contentFixture, keyPhrases: ['labelled'] };
    await handle.db.insert(contentDnas).values({
      workspaceId: LOCAL_WORKSPACE_ID,
      assetId: proj!.sourceAssetId,
      schemaVersion: 1,
      data: labelled,
    });
    const analyzeSrc: JobHandler = async () => {
      calls++;
      const result: AnalyzeSrcResult = {
        contentDna: contentFixture,
        frames: [],
        matteMp4Base64: null,
      };
      return result;
    };
    for (let v = 0; v < 2; v++) {
      await pipeline.createGeneration({ workspaceId: LOCAL_WORKSPACE_ID, projectId: p.projectId });
      await dispatcher(
        async () => ({ styleDna: styleFixture, frames: [], lutCube: null }),
        analyzeSrc,
      ).drain();
    }
    expect(calls).toBe(1);
    const rows = await handle.db
      .select()
      .from(contentDnas)
      .where(eq(contentDnas.assetId, proj!.sourceAssetId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.data).toEqual(labelled);
    expect(rows[0]!).toMatchObject({ matteChecked: true, mattePath: null });
  });
});

describe('plan stage: reference timeline (engine 1)', () => {
  it('sends the reference to the planner once, saves its timeline and reuses it', async () => {
    const editPlan = JSON.parse(
      readFileSync(
        new URL('../../../packages/schemas/fixtures/valid/edit-plan.minimal.json', import.meta.url),
        'utf8',
      ),
    ) as EditPlan;
    const timeline: ReferenceTimeline = {
      summary: 'Talking head with typewriter titles.',
      events: [
        {
          at: 0.4,
          until: 2,
          layer: 'text',
          technique: 'typewriterTitle',
          description: 'title types on',
          text: 'LEADS',
          position: 'center',
          animation: 'typewriter',
          colors: ['#ffffff'],
          font: 'condensed bold',
          trigger: "says 'leads'",
          assetPrompt: null,
          needsUserFootage: false,
        },
      ],
    };
    const inputs: PlanInput[] = [];
    const plan: JobHandler = async (_job, _report, input) => {
      const parsed = PlanInput.parse(input);
      inputs.push(parsed);
      const result: PlanResult = {
        editPlan: {
          ...editPlan,
          broll: [{ at: 0.2, until: 1.2, assetId: 'broll-0', motion: 'still', animated: true }],
        },
        styleDna: parsed.styleDna,
        contentDna: parsed.contentDna,
        referenceTimeline: parsed.referenceTimeline ?? timeline,
        assets: [
          { id: 'sticker-0', pngBase64: tinyJpeg, mp4Base64: null },
          { id: 'broll-0', pngBase64: tinyJpeg, mp4Base64: tinyJpeg },
        ],
        generatedMusic: null,
        aiCalls: [],
      };
      return result;
    };
    const analyzeRef: JobHandler = async () => ({
      styleDna: styleFixture,
      frames: [],
      lutCube: null,
    });
    const run = () =>
      new Dispatcher(
        queue,
        pipeline,
        { analyze_ref: analyzeRef, analyze_src: analyzeSrcOk, plan, render: ok },
        {
          hooks: {
            analyze_ref: stageHooks(deps()).analyze_ref,
            analyze_src: stageHooks(deps()).analyze_src,
            plan: stageHooks(deps()).plan,
          },
        },
      ).drain();
    const sha = 'c'.repeat(64);
    for (const p of [await project(sha), await project(sha)]) {
      await pipeline.createGeneration({ workspaceId: LOCAL_WORKSPACE_ID, projectId: p.projectId });
      await run();
    }
    expect(inputs).toHaveLength(2);
    expect(inputs[0]?.referenceVideoUrl).toContain('reference-' + sha);
    expect(inputs[0]?.referenceTimeline).toBeNull();
    expect(inputs[1]?.referenceVideoUrl).toBeNull();
    expect(inputs[1]?.referenceTimeline).toEqual(timeline);
    const [dna] = await handle.db.select().from(styleDnas).where(eq(styleDnas.fingerprint, sha));
    expect(dna?.timeline).toEqual(timeline);
    // Generated stickers are stored per generation for the renderer.
    const gens = await handle.db.select().from(generations);
    const stored = await Promise.all(
      gens.map((g) => storage.size({ bucket: ASSETS, key: `generated/${g.id}/sticker-0.png` })),
    );
    expect(stored.filter((n) => n !== null).length).toBeGreaterThanOrEqual(2);
    // An animated B-roll plate keeps its still and gains its moving clip.
    const clips = await Promise.all(
      gens.map((g) => storage.size({ bucket: ASSETS, key: `generated/${g.id}/broll-0.mp4` })),
    );
    expect(clips.filter((n) => n !== null).length).toBeGreaterThanOrEqual(2);
  });
});

describe('ai_calls', () => {
  it('writes one row per model call with prompt ref, model, tokens, cost and latency', async () => {
    const p = await project('d'.repeat(64));
    const gen = await pipeline.createGeneration({
      workspaceId: LOCAL_WORKSPACE_ID,
      projectId: p.projectId,
    });
    await recordAiCalls(handle.db, gen.id, [
      {
        role: 'fast',
        modelId: 'fast/one',
        promptRef: 'content-beats@1',
        tokensIn: null,
        tokensOut: null,
        costUsd: null,
        latencyMs: 30,
        ok: false,
        error: 'HTTP 503',
      },
      {
        role: 'fast',
        modelId: 'fast/two',
        promptRef: 'content-beats@1',
        tokensIn: 812,
        tokensOut: 64,
        costUsd: 0.0021,
        latencyMs: 1200,
        ok: true,
        error: null,
      },
    ]);
    const rows = await handle.db.select().from(aiCalls).where(eq(aiCalls.generationId, gen.id));
    expect(
      rows.map((r) => [
        r.modelId,
        r.promptRef,
        r.tokensIn,
        r.tokensOut,
        r.costUsd,
        r.latencyMs,
        r.ok,
      ]),
    ).toEqual([
      ['fast/one', 'content-beats@1', null, null, null, 30, false],
      ['fast/two', 'content-beats@1', 812, 64, '0.002100', 1200, true],
    ]);
  });
});

describe('planMusicInput (engine 7)', () => {
  const withSong = (offsetSec?: number): StyleDNA => ({
    ...styleFixture,
    music: {
      ...(styleFixture.music as Exclude<StyleDNA['music'], 'unknown'>),
      match: { title: 'Vaathi Coming', artist: 'Anirudh', ...(offsetSec ? { offsetSec } : {}) },
    },
  });

  it('plays the uploaded copy of the reference song from where the reference used it', async () => {
    const db = handle.db;
    const rows = await db
      .insert(musicTracks)
      .values([
        {
          workspaceId: LOCAL_WORKSPACE_ID,
          source: 'upload',
          title: 'Other song',
          licence: 'x',
          bpm: 118,
          gcsPath: 'gs://replicut-assets/music/a.m4a',
        },
        {
          workspaceId: LOCAL_WORKSPACE_ID,
          source: 'upload',
          title: 'vaathi  coming!',
          artist: 'ANIRUDH',
          licence: 'x',
          gcsPath: 'gs://replicut-assets/music/b.m4a',
        },
      ])
      .returning();
    const same = rows[1]!;
    const other = rows[0]!;

    const matched = await planMusicInput(
      db,
      LOCAL_WORKSPACE_ID,
      { mode: 'match' },
      withSong(42),
      null,
    );
    expect(matched).toMatchObject({ mode: 'track', track: { id: same.id, offsetSec: 42 } });

    const picked = await planMusicInput(
      db,
      LOCAL_WORKSPACE_ID,
      { mode: 'track', trackId: other.id },
      withSong(42),
      null,
    );
    expect(picked).toMatchObject({ mode: 'track', track: { id: other.id, offsetSec: null } });

    const noSong = await planMusicInput(
      db,
      LOCAL_WORKSPACE_ID,
      { mode: 'match' },
      styleFixture,
      null,
    );
    expect(noSong.mode).toBe('match');
    expect(noSong.library.map((t) => t.id)).toEqual(expect.arrayContaining([same.id, other.id]));

    for (const mode of ['instagram', 'none'] as const) {
      expect(await planMusicInput(db, LOCAL_WORKSPACE_ID, { mode }, withSong(), null)).toEqual({
        mode,
        track: null,
        library: [],
      });
    }
    // An unreadable stored choice falls back to matching the reference.
    const bad = await planMusicInput(db, LOCAL_WORKSPACE_ID, { mode: 'nope' }, styleFixture, null);
    expect(bad.mode).toBe('match');
  });
});
