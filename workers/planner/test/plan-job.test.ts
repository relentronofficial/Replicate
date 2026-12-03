import { execFileSync } from 'node:child_process';
import { FixtureProvider, FixtureVideoProvider, falRoute } from '@replicut/ai';
import { PlanResult, type EditPlan, type ReferenceTimeline } from '@replicut/schemas';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { heuristicPlan } from '../src/heuristic.js';
import { JobFailed, runPlan } from '../src/plan-job.js';
import { planInput } from './fixtures.js';

const noReport = async () => {};

/** The caption text the reasoning model returns for every cue of a plan. */
function captionReply(plan: EditPlan, suffix = '') {
  return {
    cues: plan.segments.flatMap((s, i) =>
      (s.caption?.cues ?? []).map((c, k) => ({
        id: `${i}.${k}`,
        lines: c.lines.map((l) => `${l.toLowerCase()}${suffix}`),
        highlight: [],
      })),
    ),
  };
}

describe('plan with a model', () => {
  it('keeps the code plan; the model rewrites caption text and picks keyword titles', async () => {
    const input = planInput();
    const base = heuristicPlan(input.styleDna, input.contentDna);
    const offline = (await runPlan(planInput(), noReport, null)).editPlan;
    const provider = new FixtureProvider(() => ({
      content: JSON.stringify({
        ...captionReply(base, '!'),
        titles: [{ id: '0.0', text: 'BUSINESS', accent: 'START' }],
      }),
      costUsd: 0.004,
    }));
    const result = PlanResult.parse(await runPlan(input, noReport, provider));
    const plan = result.editPlan;
    // Same cuts, framing and effects as the deterministic plan.
    expect(plan.segments.map((s) => [s.in, s.out, s.crop, s.effects])).toEqual(
      offline.segments.map((s) => [s.in, s.out, s.crop, s.effects]),
    );
    // The title shows when its cue is spoken and replaces that cue's caption.
    const cue = base.segments[0]!.caption!.cues![0]!;
    expect(plan.overlays).toEqual([
      expect.objectContaining({ text: 'BUSINESS', accent: 'START', at: cue.at }),
    ]);
    expect(plan.segments[0]!.caption?.cues?.[0]?.at).not.toBe(cue.at);
    const lines = plan.segments.flatMap((s) => (s.caption?.cues ?? []).flatMap((c) => c.lines));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.endsWith('!'))).toBe(true);
    // A boom lands with the hook title.
    expect(plan.sfx).toEqual(expect.arrayContaining([{ at: cue.at, kind: 'boom', gainDb: -8 }]));
    expect(result.aiCalls.map((c) => [c.promptRef, c.ok])).toEqual([['edit-captions@6', true]]);
  });

  it('draws the stickers the director picks and ships them with the plan', async () => {
    const input = planInput();
    const base = heuristicPlan(input.styleDna, input.contentDna);
    const provider = new FixtureProvider(() => ({
      content: JSON.stringify({
        ...captionReply(base),
        stickers: [{ id: '0.0', subject: 'a glossy 3D rocket', ref: 0 }],
      }),
    }));
    const result = PlanResult.parse(await runPlan(input, noReport, provider));
    expect(provider.imageRequests).toEqual([
      expect.objectContaining({ model: 'image/one', aspectRatio: '1:1' }),
    ]);
    expect(provider.imageRequests[0]?.prompt).toContain('a glossy 3D rocket');
    expect(result.assets.map((a) => a.id)).toEqual(['sticker-0']);
    // A real PNG with alpha came out of the keyer.
    expect(Buffer.from(result.assets[0]!.pngBase64, 'base64').subarray(1, 4).toString()).toBe(
      'PNG',
    );
    expect(result.editPlan.overlays).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'sticker', assetId: 'sticker-0' })]),
    );
    expect(result.aiCalls.map((c) => c.promptRef)).toContain('asset-sticker@1');
  });

  it('goes on without stickers when the image models fail', async () => {
    const input = planInput();
    const base = heuristicPlan(input.styleDna, input.contentDna);
    const provider = new FixtureProvider(() => ({
      content: JSON.stringify({
        ...captionReply(base),
        stickers: [{ id: '0.0', subject: 'a glossy 3D rocket' }],
      }),
    }));
    provider.imageError = 'HTTP 503';
    const result = PlanResult.parse(await runPlan(input, noReport, provider));
    expect(result.assets).toEqual([]);
    expect(result.editPlan.overlays?.some((o) => o.type === 'sticker') ?? false).toBe(false);
  });

  describe('background replacement (engine 3)', () => {
    const timeline: ReferenceTimeline = {
      summary: 'Speaker cut out over a purple studio.',
      events: [
        {
          at: 0,
          until: 6,
          layer: 'background',
          technique: 'backgroundReplace',
          description: 'speaker cut out over a dark purple studio with neon lines, slow push in',
          text: null,
          position: 'full',
          animation: 'slow push in',
          colors: ['#3a1078'],
          font: null,
          trigger: null,
          assetPrompt: null,
          needsUserFootage: false,
        },
      ],
    };

    it('draws the backdrop the director picks and places it at that cue', async () => {
      const input = planInput({ referenceTimeline: timeline, subjectMatte: true });
      const base = heuristicPlan(input.styleDna, input.contentDna);
      const provider = new FixtureProvider(() => ({
        content: JSON.stringify({
          ...captionReply(base),
          backgrounds: [{ id: '0.0', scene: 'a neon purple studio', ref: 0 }],
        }),
      }));
      const result = PlanResult.parse(await runPlan(input, noReport, provider));
      expect(provider.imageRequests).toEqual([
        expect.objectContaining({ model: 'image/one', aspectRatio: '9:16' }),
      ]);
      expect(provider.imageRequests[0]?.prompt).toContain('a neon purple studio');
      expect(provider.imageRequests[0]?.prompt).toContain('#3a1078');
      expect(result.assets.map((a) => a.id)).toEqual(['background-0']);
      const [bg] = result.editPlan.backgrounds ?? [];
      expect(bg).toMatchObject({ at: 0, assetId: 'background-0', motion: 'push' });
      expect(bg!.until).toBeGreaterThan(2);
      expect(result.editPlan.sfx).toEqual(
        expect.arrayContaining([expect.objectContaining({ at: 0, kind: 'whoosh' })]),
      );
      expect(result.aiCalls.map((c) => c.promptRef)).toContain('asset-background@1');
    });

    it("redraws the reference's backdrop when the model names none", async () => {
      const input = planInput({ referenceTimeline: timeline, subjectMatte: true });
      const base = heuristicPlan(input.styleDna, input.contentDna);
      const provider = new FixtureProvider(() => ({
        content: JSON.stringify(captionReply(base)),
      }));
      const result = PlanResult.parse(await runPlan(input, noReport, provider));
      expect(provider.imageRequests[0]?.prompt).toContain('dark purple studio');
      expect(result.editPlan.backgrounds).toHaveLength(1);
    });

    it('keeps the original background without a subject matte', async () => {
      const input = planInput({ referenceTimeline: timeline, subjectMatte: false });
      const base = heuristicPlan(input.styleDna, input.contentDna);
      const provider = new FixtureProvider(() => ({
        content: JSON.stringify({
          ...captionReply(base),
          backgrounds: [{ id: '0.0', scene: 'a neon purple studio', ref: 0 }],
        }),
      }));
      const result = PlanResult.parse(await runPlan(input, noReport, provider));
      expect(provider.imageRequests).toEqual([]);
      expect(result.editPlan.backgrounds).toBeUndefined();
    });
  });

  it('draws B-roll for the cues the director picks and cuts it in', async () => {
    const timeline: ReferenceTimeline = {
      summary: 'Talking head with B-roll.',
      events: [
        {
          at: 3,
          until: 5,
          layer: 'insert',
          technique: 'brollImage',
          description: 'full-screen photo of a busy office',
          text: null,
          position: 'full',
          animation: 'slow push in',
          colors: [],
          font: null,
          trigger: 'the word office',
          assetPrompt: null,
          needsUserFootage: false,
        },
      ],
    };
    const input = planInput({ referenceTimeline: timeline });
    const base = heuristicPlan(input.styleDna, input.contentDna);
    const cues = base.segments.flatMap((s, i) =>
      (s.caption?.cues ?? []).map((_, k) => `${i}.${k}`),
    );
    const provider = new FixtureProvider(() => ({
      content: JSON.stringify({
        ...captionReply(base),
        broll: [{ id: cues.at(-1), scene: 'a glass sales funnel on a desk', ref: 0 }],
      }),
    }));
    const result = PlanResult.parse(await runPlan(input, noReport, provider));
    expect(provider.imageRequests[0]).toMatchObject({ aspectRatio: '9:16' });
    expect(provider.imageRequests[0]?.prompt).toContain('a glass sales funnel on a desk');
    expect(result.assets.map((a) => a.id)).toEqual(['broll-0']);
    const [cut] = result.editPlan.broll ?? [];
    expect(cut).toMatchObject({ assetId: 'broll-0', motion: 'push' });
    expect(cut!.until - cut!.at).toBeCloseTo(2, 1);
    expect(result.aiCalls.map((c) => c.promptRef)).toContain('asset-broll@1');
  });

  it('animates the B-roll still into a moving clip (image-to-video)', async () => {
    const timeline: ReferenceTimeline = {
      summary: 'Talking head with B-roll.',
      events: [
        {
          at: 3,
          until: 5,
          layer: 'insert',
          technique: 'brollImage',
          description: 'full-screen photo of a busy office',
          text: null,
          position: 'full',
          animation: 'slow push in',
          colors: [],
          font: null,
          trigger: 'the word office',
          assetPrompt: null,
          needsUserFootage: false,
        },
      ],
    };
    const input = planInput({ referenceTimeline: timeline });
    const base = heuristicPlan(input.styleDna, input.contentDna);
    const cues = base.segments.flatMap((s, i) =>
      (s.caption?.cues ?? []).map((_, k) => `${i}.${k}`),
    );
    const provider = new FixtureProvider(() => ({
      content: JSON.stringify({
        ...captionReply(base),
        broll: [{ id: cues.at(-1), scene: 'a glass sales funnel on a desk', ref: 0 }],
      }),
    }));
    // A 1 s 16:9 clip: the planner re-encodes it to 720x1280.
    const clip = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=24:d=1',
      '-pix_fmt',
      'yuv420p',
      '-f',
      'mp4',
      '-movflags',
      'frag_keyframe+empty_moov',
      '-',
    ]);
    const video = new FixtureVideoProvider(async () => clip);
    const result = PlanResult.parse(
      await runPlan(input, noReport, provider, [falRoute(video, 'kling/v4/flash/image-to-video')]),
    );
    expect(video.requests).toHaveLength(1);
    expect(video.requests[0]?.imageUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(video.requests[0]?.prompt).toContain('a glass sales funnel on a desk');
    const [asset] = result.assets;
    expect(asset?.mp4Base64).toBeTruthy();
    const probe = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-'],
      { input: Buffer.from(asset!.mp4Base64!, 'base64') },
    )
      .toString()
      .trim();
    expect(probe).toBe('720,1280');
    expect(result.editPlan.broll?.[0]).toMatchObject({ assetId: 'broll-0', animated: true });
    expect(result.aiCalls.find((c) => c.promptRef === 'asset-motion@1')).toMatchObject({
      ok: true,
    });

    // A failed generation leaves the still in place.
    const failing = new FixtureVideoProvider(async () => {
      throw new Error('fal 500');
    });
    const still = PlanResult.parse(
      await runPlan(input, noReport, provider, [
        falRoute(failing, 'kling/v4/flash/image-to-video'),
      ]),
    );
    expect(still.assets[0]?.mp4Base64).toBeNull();
    expect(still.editPlan.broll?.[0]?.animated).toBeUndefined();
    expect(still.aiCalls.find((c) => c.promptRef === 'asset-motion@1')).toMatchObject({
      ok: false,
    });
  }, 60_000);

  it('retries a reply that drops cues, then keeps the recognised words', async () => {
    const provider = new FixtureProvider(() => ({ content: JSON.stringify({ cues: [] }) }));
    const offline = (await runPlan(planInput(), noReport, null)).editPlan;
    const result = await runPlan(planInput(), noReport, provider);
    expect(result.editPlan).toEqual(offline);
    expect(provider.requests.map((r) => r.model)).toEqual([
      'reason/one',
      'reason/one',
      'reason/two',
      'reason/two',
    ]);
    const retry = provider.requests[1]!.messages.at(-1)!.content as string;
    expect(retry).toContain('missing cues: 0.0');
  });

  it('rejects caption lines past the safe zone', async () => {
    const offline = (await runPlan(planInput(), noReport, null)).editPlan;
    const provider = new FixtureProvider(() => ({
      content: JSON.stringify(
        captionReply(
          heuristicPlan(planInput().styleDna, planInput().contentDna),
          ' and a much longer tail of words',
        ),
      ),
    }));
    const result = await runPlan(planInput(), noReport, provider);
    expect(result.editPlan).toEqual(offline);
    const retry = provider.requests[1]!.messages.at(-1)!.content as string;
    expect(retry).toContain('keep lines to 30');
  });

  it('fails with PLAN_INVALID when the source is too short, whatever the model', async () => {
    const input = planInput();
    input.contentDna = { ...input.contentDna, durationSec: 6, transcript: [], silences: [] };
    const err = await runPlan(
      input,
      noReport,
      new FixtureProvider(() => ({ content: '{}' })),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobFailed);
    expect((err as JobFailed).failure).toMatchObject({ code: 'PLAN_INVALID', retryable: false });
  });

  it('labels beats with the fast model when the source has none', async () => {
    const input = planInput();
    input.contentDna.beats = [];
    const labels = {
      beats: [{ beat: 'hook', s: 0, e: 3, text: 'business start', score: 0.8 }],
      keyPhrases: [],
    };
    const provider = new FixtureProvider((req) =>
      req.model.startsWith('fast')
        ? { content: JSON.stringify(labels) }
        : { content: JSON.stringify({ cues: [] }) },
    );
    const result = await runPlan(input, noReport, provider);
    expect(result.contentDna.beats).toEqual(labels.beats);
  });
});

describe('offline mode', () => {
  it('plans without a model', async () => {
    const result = await runPlan(planInput(), noReport, null);
    expect(result.aiCalls).toEqual([]);
    expect(result.editPlan.segments.length).toBeGreaterThan(0);
  });
});

describe('plan endpoint', () => {
  const steps: string[] = [];
  const callback = Fastify();
  let progressUrl: string;
  beforeAll(async () => {
    callback.post('/p', async (req, reply) => {
      steps.push((req.body as { step: string }).step);
      return reply.code(204).send();
    });
    progressUrl = `${await callback.listen({ host: '127.0.0.1', port: 0 })}/p`;
  });
  afterAll(() => callback.close());

  const delivery = (input: unknown) => ({
    jobId: '0193aaaa-0000-7000-8000-000000000001',
    generationId: '0193aaaa-0000-7000-8000-000000000002',
    type: 'plan',
    attempt: 1,
    progressUrl,
    input,
  });

  it('runs a plan job and reports progress', async () => {
    const res = await buildApp({ providerFactory: () => null }).inject({
      method: 'POST',
      url: '/internal/jobs/plan',
      payload: delivery(planInput()),
    });
    expect(res.statusCode).toBe(200);
    expect(PlanResult.safeParse(res.json()).success).toBe(true);
    expect(steps).toEqual(['mapping_style', 'finding_beats', 'writing_plan', 'writing_plan']);
  });

  it('rejects invalid input and other job types', async () => {
    const app = buildApp({ providerFactory: () => null });
    expect(
      (
        await app.inject({ method: 'POST', url: '/internal/jobs/plan', payload: delivery({}) })
      ).json(),
    ).toMatchObject({ code: 'BAD_INPUT' });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/internal/jobs/render',
          payload: { ...delivery({}), type: 'render' },
        })
      ).statusCode,
    ).toBe(404);
  });
});
