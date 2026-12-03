import {
  AiError,
  AiService,
  ModelRouter,
  OpenRouterProvider,
  PromptRegistry,
  heuristicBeats,
  judgeStyle,
  labelContent,
  writeCaptions,
  type ChatProvider,
  type StampChoice,
  type StickerChoice,
  type BackgroundChoice,
  type BrollChoice,
  type TitleChoice,
  type VideoRoute,
  videoRoutes,
} from '@replicut/ai';
import {
  JobDelivery,
  PlanInput,
  type AiCallLog,
  planDurationSec,
  type JobFailure,
  type PlanResult,
} from '@replicut/schemas';
import type { FastifyInstance } from 'fastify';
import {
  animatePlates,
  generatePlates,
  generateStickers,
  type GeneratedBackground,
  type GeneratedSticker,
} from './assets.js';
import { decompose } from './decompose.js';
import {
  backgroundArtStyle,
  backgroundEvents,
  fallbackBackgrounds,
  referenceBrief,
  stickerArtStyle,
  titleCountFromReference,
} from './director.js';
import { PlanImpossible, heuristicPlan } from './heuristic.js';
import { decorate, ruleTitles, titleCountFor } from './motion.js';
import { chooseMusic, type GeneratedMusic } from './music.js';

type Report = (step: string, pct: number) => Promise<void>;

export class JobFailed extends Error {
  constructor(
    readonly status: number,
    readonly failure: JobFailure,
  ) {
    super(failure.message);
  }
}

class JobTakenBack extends Error {}

/** Chat provider for a job: OpenRouter when a key is set, otherwise none (offline mode). */
export type ProviderFactory = () => ChatProvider | null;

export const envProvider: ProviderFactory = () => {
  const apiKey = process.env['OPENROUTER_API_KEY'];
  return apiKey ? new OpenRouterProvider({ apiKey }) : null;
};

/**
 * Image-to-video routes for a job: fal.ai's Kling when FAL_KEY is set, then OpenRouter's video
 * models with the OpenRouter key; none means stills with a camera move.
 */
export type VideoFactory = () => VideoRoute[];

export const envVideo: VideoFactory = () =>
  videoRoutes({
    falKey: process.env['FAL_KEY'],
    openRouterKey: process.env['OPENROUTER_API_KEY'],
    models: process.env['VIDEO_MODELS'],
    falModel: process.env['VIDEO_MODEL'],
  });

const prompts = new PromptRegistry();
/** Per-generation model spend cap (PRD 7.7: about INR 15). */
const BUDGET_USD = Number(process.env['AI_BUDGET_USD'] ?? '0.18');
/** Reference decomposition spend cap; runs once per reference, then the timeline is cached. */
const DECOMPOSE_BUDGET_USD = Number(process.env['AI_DECOMPOSE_BUDGET_USD'] ?? '0.8');
/** Sticker drawing spend cap per Reel (engine 4). */
const IMAGE_BUDGET_USD = Number(process.env['AI_IMAGE_BUDGET_USD'] ?? '0.6');
/** Image-to-video: clips per Reel and spend cap per Reel (engine 4, motion). */
const VIDEO_MAX_CLIPS = Number(process.env['VIDEO_MAX_CLIPS'] ?? '3');
const VIDEO_BUDGET_USD = Number(process.env['VIDEO_BUDGET_USD'] ?? '1.5');
/** Music composing spend cap per Reel (engine 7): a 30 s clip is about USD 0.04. */
const MUSIC_BUDGET_USD = Number(process.env['MUSIC_BUDGET_USD'] ?? '0.2');

async function dataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`frame download failed: HTTP ${res.status}`);
  return `data:image/jpeg;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
}

/**
 * The plan job (PRD 7.1 engines 1-3): vision labels for a new StyleDNA, story beats for the
 * source, then the EditPlan. The plan's structure always comes from the deterministic planner (cuts
 * from measured silences and word times, the reference's pace, effects and look); with a model,
 * the caption text is rewritten in the chosen script. Model failures fall back to measured
 * values, position-based beats and the recognised words.
 */
export async function runPlan(
  input: PlanInput,
  report: Report,
  provider: ChatProvider | null,
  video: VideoRoute[] = [],
): Promise<PlanResult> {
  const ai = provider
    ? new AiService({
        provider,
        router: new ModelRouter(input.models),
        prompts,
        budgetUsd: BUDGET_USD,
      })
    : null;
  let style = input.styleDna;
  let content = input.contentDna;

  await report('mapping_style', 10);
  if (ai && input.judgeStyle && input.referenceFrameUrls.length > 0) {
    try {
      style = await judgeStyle(ai, style, await Promise.all(input.referenceFrameUrls.map(dataUrl)));
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
    }
  }

  // Engine 1: the whole reference, watched with sound, once per reference.
  let referenceTimeline = input.referenceTimeline;
  const decomposeCalls: AiCallLog[] = [];
  if (provider && !referenceTimeline && input.referenceVideoUrl) {
    const video = new AiService({
      provider,
      router: new ModelRouter(input.models),
      prompts,
      budgetUsd: DECOMPOSE_BUDGET_USD,
    });
    try {
      referenceTimeline = await decompose(video, input.referenceVideoUrl);
    } catch (err) {
      // The edit still renders from the measured style when the video model cannot help.
      if (!(err instanceof AiError)) console.error('reference decomposition failed', String(err));
    }
    decomposeCalls.push(...video.calls);
  }

  await report('finding_beats', 35);
  if (content.beats.length === 0) {
    content = ai
      ? await labelContent(ai, content).catch(() => heuristicBeats(content))
      : heuristicBeats(content);
  }

  await report('writing_plan', 60);
  let editPlan;
  try {
    // Structure from code (keep all speech, cut pauses, reference pace and effects); the model
    // only rewrites caption text. If it cannot, the measured captions stay.
    editPlan = heuristicPlan(style, content);
  } catch (err) {
    if (err instanceof PlanImpossible) {
      throw new JobFailed(422, {
        code: 'PLAN_INVALID',
        message: err.message.slice(0, 480),
        retryable: false,
        aiCalls: ai?.calls ?? [],
      });
    }
    throw err;
  }
  // Captions in the user's script and keyword titles from the model; rules when it cannot.
  let titles: TitleChoice[] | null = null;
  let stamps: StampChoice[] = [];
  let stickerChoices: StickerChoice[] = [];
  let backgroundChoices: BackgroundChoice[] = [];
  let brollChoices: BrollChoice[] = [];
  const seconds = planDurationSec(editPlan);
  // With the reference timeline, as many titles as the reference has per second.
  const titleCount = referenceTimeline
    ? titleCountFromReference(referenceTimeline, seconds)
    : titleCountFor(seconds);
  if (ai) {
    try {
      const written = await writeCaptions(
        ai,
        editPlan,
        input.captionScript,
        content.durationSec,
        content.keyPhrases,
        titleCount,
        referenceBrief(referenceTimeline),
      );
      editPlan = written.plan;
      if (written.titles.length) titles = written.titles;
      stamps = written.stamps;
      stickerChoices = written.stickers;
      backgroundChoices = written.backgrounds;
      brollChoices = written.broll;
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
    }
  }
  // Engine 3: backdrops for the reference's background replacements (needs the subject matte).
  const wantBackgrounds =
    input.subjectMatte && backgroundEvents(referenceTimeline).length > 0
      ? backgroundChoices.length
        ? backgroundChoices.map((b) => ({ cue: b.id, scene: b.scene, ref: b.ref }))
        : fallbackBackgrounds(referenceTimeline)
      : [];
  // Engine 4: draw the stickers the director asked for.
  let generated: GeneratedSticker[] = [];
  let backdrops: GeneratedBackground[] = [];
  let cutaways: GeneratedBackground[] = [];
  const imageCalls: AiCallLog[] = [];
  if (provider && (stickerChoices.length || wantBackgrounds.length || brollChoices.length)) {
    await report('writing_plan', 80);
    const images = new AiService({
      provider,
      router: new ModelRouter(input.models),
      prompts,
      budgetUsd: IMAGE_BUDGET_USD,
    });
    backdrops = await generatePlates(
      images,
      'background',
      wantBackgrounds,
      backgroundArtStyle(referenceTimeline),
    );
    // B-roll only where the reference cuts away too (the model names the reference event).
    cutaways = await generatePlates(
      images,
      'broll',
      brollChoices.map((b) => ({ cue: b.id, scene: b.scene, ref: b.ref })),
      backgroundArtStyle(referenceTimeline),
    );
    generated = await generateStickers(images, stickerChoices, stickerArtStyle(referenceTimeline));
    imageCalls.push(...images.calls);
  }
  // Engine 4, motion: B-roll first (it fills the screen), then backdrops, as moving clips.
  let clips = new Map<string, Buffer>();
  const plates = [
    ...cutaways.filter((b) => b.cue !== undefined).map((b) => ({ ...b, kind: 'broll' as const })),
    ...backdrops.map((b) => ({ ...b, kind: 'background' as const })),
  ];
  if (video.length && plates.length && VIDEO_MAX_CLIPS > 0) {
    await report('animating_broll', 85);
    const animated = await animatePlates(video, plates, {
      maxClips: VIDEO_MAX_CLIPS,
      budgetUsd: VIDEO_BUDGET_USD,
      seconds: 5,
      timeoutMs: 6 * 60_000,
      prompts,
    });
    clips = animated.clips;
    imageCalls.push(...animated.calls);
  }
  editPlan = decorate(
    editPlan,
    style,
    content,
    titles ?? ruleTitles(editPlan, content.keyPhrases, titleCount || undefined),
    {
      timeline: referenceTimeline,
      stamps,
      handle: input.instagramHandle,
      stickers: generated.map((g) => ({ id: g.choice.id, assetId: g.id, ref: g.choice.ref })),
      backgrounds: backdrops.map((b) => ({
        ...(b.cue !== undefined ? { id: b.cue } : {}),
        ...(b.share !== undefined ? { share: b.share } : {}),
        assetId: b.id,
        ref: b.ref,
      })),
      subjectMatte: input.subjectMatte,
      broll: cutaways.flatMap((b) =>
        b.cue !== undefined ? [{ id: b.cue, assetId: b.id, ref: b.ref }] : [],
      ),
    },
  );
  if (clips.size) {
    const mark = <T extends { assetId: string }>(xs: T[] | undefined) =>
      xs?.map((x) => (clips.has(x.assetId) ? { ...x, animated: true } : x));
    editPlan = {
      ...editPlan,
      ...(editPlan.backgrounds ? { backgrounds: mark(editPlan.backgrounds) } : {}),
      ...(editPlan.broll ? { broll: mark(editPlan.broll) } : {}),
    };
  }
  // Engine 7: the music the project asked for.
  let generatedMusic: GeneratedMusic | null = null;
  const musicCalls: AiCallLog[] = [];
  if (input.music.mode !== 'none' && input.music.mode !== 'instagram') {
    await report('choosing_music', 92);
    const musicAi = provider
      ? new AiService({
          provider,
          router: new ModelRouter(input.models),
          prompts,
          budgetUsd: MUSIC_BUDGET_USD,
        })
      : null;
    const chosen = await chooseMusic(input, editPlan, style, referenceTimeline, musicAi);
    if (chosen.music) editPlan = { ...editPlan, music: chosen.music };
    generatedMusic = chosen.generated;
    musicCalls.push(...(musicAi?.calls ?? []));
  }
  await report('writing_plan', 100);
  return {
    editPlan,
    styleDna: style,
    contentDna: content,
    referenceTimeline,
    // Only the images the plan uses travel to storage.
    assets: [...backdrops, ...cutaways, ...generated]
      .filter(
        (g) =>
          editPlan.overlays?.some((o) => o.type === 'sticker' && o.assetId === g.id) ||
          editPlan.backgrounds?.some((b) => b.assetId === g.id) ||
          editPlan.broll?.some((b) => b.assetId === g.id),
      )
      .map(({ id, pngBase64 }) => ({
        id,
        pngBase64,
        mp4Base64: clips.get(id)?.toString('base64') ?? null,
      })),
    generatedMusic,
    aiCalls: [...decomposeCalls, ...(ai?.calls ?? []), ...imageCalls, ...musicCalls],
  };
}

export function registerPlanJob(
  app: FastifyInstance,
  providerFactory: ProviderFactory,
  videoFactory: VideoFactory = envVideo,
): void {
  app.post('/internal/jobs/:type', async (req, reply) => {
    const fail = (status: number, f: JobFailure) => reply.code(status).send(f);
    const delivery = JobDelivery.safeParse(req.body);
    if (
      (req.params as { type?: string }).type !== 'plan' ||
      !delivery.success ||
      delivery.data.type !== 'plan'
    ) {
      return fail(404, {
        code: 'UNKNOWN_JOB',
        message: 'This worker handles plan jobs.',
        retryable: false,
      });
    }
    const input = PlanInput.safeParse(delivery.data.input);
    if (!input.success) {
      return fail(422, {
        code: 'BAD_INPUT',
        message: input.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')
          .slice(0, 500),
        retryable: false,
      });
    }
    const progressUrl = delivery.data.progressUrl;
    const report: Report = async (step, pct) => {
      const res = await fetch(progressUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ step, pct }),
      });
      if (!res.ok) throw new JobTakenBack();
    };
    try {
      return await runPlan(input.data, report, providerFactory(), videoFactory());
    } catch (err) {
      if (err instanceof JobFailed) return fail(err.status, err.failure);
      if (err instanceof JobTakenBack) {
        return fail(409, {
          code: 'JOB_NOT_RUNNING',
          message: 'Job was taken back.',
          retryable: false,
        });
      }
      req.log.error({ err }, 'plan failed');
      return fail(500, {
        code: 'PLAN_FAILED',
        message: String(err).slice(0, 500),
        retryable: true,
      });
    }
  });
}
