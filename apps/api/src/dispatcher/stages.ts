import {
  aiCalls,
  aiModels,
  assets,
  contentDnas,
  generations,
  musicTracks,
  projects,
  references,
  styleDnas,
  users,
  type Database,
  type StoredFrame,
} from '@replicut/db';
import type { DbOrTx, Job, StageHooks } from '@replicut/queue';
import { JobError } from '@replicut/queue';
import {
  AnalyzeRefResult,
  AnalyzeSrcResult,
  MusicChoice,
  PlanResult,
  RenderResult,
  StyleDNA,
  captionStyleFor,
  type AiCallLog,
  type AnalyzeRefInput,
  type AnalyzeSrcInput,
  type JobType,
  type PlanInput,
  type PlanTrack,
  type RenderInput,
} from '@replicut/schemas';
import { and, desc, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { fromGsUri, toGsUri, type ObjectStorage } from '../storage/object-storage.js';

export interface StageDeps {
  db: Database;
  storage: ObjectStorage;
  /** Bucket for derived files: sampled frames, LUTs. */
  assetsBucket: string;
  /** Bucket for finished Reels. */
  rendersBucket: string;
}

type Asset = typeof assets.$inferSelect;

/** Everything a stage needs to know about the generation a job belongs to. */
export interface JobContext {
  generation: typeof generations.$inferSelect;
  project: typeof projects.$inferSelect;
  reference: typeof references.$inferSelect;
  referenceAsset: Asset;
  sourceAsset: Asset;
}

export async function loadContext(db: DbOrTx, job: Job): Promise<JobContext> {
  const [row] = await db
    .select({ generation: generations, project: projects, reference: references })
    .from(generations)
    .innerJoin(projects, eq(projects.id, generations.projectId))
    .innerJoin(references, eq(references.id, projects.referenceId))
    .where(eq(generations.id, job.generationId));
  if (!row)
    throw new JobError({
      code: 'CONTEXT_MISSING',
      message: 'Generation not found.',
      retryable: false,
    });
  const [referenceAsset] = await db
    .select()
    .from(assets)
    .where(eq(assets.id, row.reference.assetId));
  const [sourceAsset] = await db
    .select()
    .from(assets)
    .where(eq(assets.id, row.project.sourceAssetId));
  if (!referenceAsset || !sourceAsset) {
    throw new JobError({
      code: 'CONTEXT_MISSING',
      message: 'Project media not found.',
      retryable: false,
    });
  }
  return { ...row, referenceAsset, sourceAsset };
}

/** Parses a worker result; a malformed result is a worker bug, so it is not retried. */
export function parseResult<T>(
  schema: {
    safeParse(
      v: unknown,
    ): { success: true; data: T } | { success: false; error: { message: string } };
  },
  output: unknown,
  what: string,
): T {
  const parsed = schema.safeParse(output);
  if (!parsed.success) {
    throw new JobError({
      code: 'BAD_RESULT',
      message: `${what}: ${parsed.error.message}`.slice(0, 500),
      retryable: false,
    });
  }
  return parsed.data;
}

/** Writes one `ai_calls` row per model call (PRD 7.3: prompt@version, model, tokens, cost, latency). */
export async function recordAiCalls(
  tx: DbOrTx,
  generationId: string,
  calls: AiCallLog[],
): Promise<void> {
  if (calls.length === 0) return;
  await tx.insert(aiCalls).values(
    calls.map((c) => ({
      generationId,
      role: c.role,
      modelId: c.modelId,
      promptRef: c.promptRef,
      tokensIn: c.tokensIn,
      tokensOut: c.tokensOut,
      costUsd: c.costUsd === null ? null : c.costUsd.toFixed(6),
      latencyMs: c.latencyMs,
      ok: c.ok,
      error: c.error,
    })),
  );
}

async function storeFrames(
  deps: StageDeps,
  prefix: string,
  frames: { t: number; jpegBase64: string }[],
): Promise<StoredFrame[]> {
  const stored: StoredFrame[] = [];
  for (const [i, frame] of frames.entries()) {
    const ref = { bucket: deps.assetsBucket, key: `${prefix}/${String(i).padStart(2, '0')}.jpg` };
    await deps.storage.put(ref, Buffer.from(frame.jpegBase64, 'base64'), 'image/jpeg');
    stored.push({ t: frame.t, gcsPath: toGsUri(ref) });
  }
  return stored;
}

/** Where a generated image (or its moving clip) of a generation lives. */
function generatedAssetRef(
  deps: StageDeps,
  generationId: string,
  assetId: string,
  ext: 'png' | 'mp4' = 'png',
) {
  return { bucket: deps.assetsBucket, key: `generated/${generationId}/${assetId}.${ext}` };
}

/** analyze_ref: measure the reference once per fingerprint (PRD UP-3, 7.7). */
export function analyzeRefStage(deps: StageDeps): StageHooks {
  const { db } = deps;
  return {
    async prepare(job) {
      const ctx = await loadContext(db, job);
      const fingerprint = ctx.referenceAsset.sha256;
      if (fingerprint) {
        const [cached] = await db
          .select({ id: styleDnas.id })
          .from(styleDnas)
          .where(
            and(
              eq(styleDnas.workspaceId, ctx.project.workspaceId),
              eq(styleDnas.fingerprint, fingerprint),
            ),
          );
        if (cached) {
          await db
            .update(references)
            .set({ styleDnaId: cached.id })
            .where(eq(references.id, ctx.reference.id));
          return { skip: true };
        }
      }
      const input: AnalyzeRefInput = {
        mediaUrl: deps.storage.internalReadUrl(fromGsUri(ctx.referenceAsset.gcsPath)),
      };
      return { input };
    },

    async persist(tx, job, output) {
      const result = parseResult(AnalyzeRefResult, output, 'analyze_ref result');
      const ctx = await loadContext(tx, job);
      const fingerprint = ctx.referenceAsset.sha256 ?? `asset:${ctx.referenceAsset.id}`;
      const [row] = await tx
        .insert(styleDnas)
        .values({
          workspaceId: ctx.project.workspaceId,
          fingerprint,
          schemaVersion: 1,
          data: result.styleDna,
        })
        .onConflictDoNothing()
        .returning();
      // Another generation stored this fingerprint first: reuse it.
      const styleDna =
        row ??
        (
          await tx
            .select()
            .from(styleDnas)
            .where(
              and(
                eq(styleDnas.workspaceId, ctx.project.workspaceId),
                eq(styleDnas.fingerprint, fingerprint),
              ),
            )
        )[0];
      if (!styleDna) throw new Error('StyleDNA missing after insert');
      if (row) {
        const frames = await storeFrames(deps, `frames/style/${row.id}`, result.frames);
        let data = result.styleDna;
        if (result.lutCube && data.visual !== 'unknown') {
          const lut = { bucket: deps.assetsBucket, key: `luts/${row.id}.cube` };
          await deps.storage.put(lut, result.lutCube, 'text/plain');
          data = StyleDNA.parse({ ...data, visual: { ...data.visual, lut3d: toGsUri(lut) } });
        }
        await tx.update(styleDnas).set({ data, frames }).where(eq(styleDnas.id, row.id));
      }
      await tx
        .update(references)
        .set({ styleDnaId: styleDna.id })
        .where(eq(references.id, ctx.reference.id));
    },
  };
}

/** analyze_src: one ContentDNA per source asset, reused by later versions of a project. */
export function analyzeSrcStage(deps: StageDeps): StageHooks {
  const { db } = deps;
  return {
    async prepare(job) {
      const ctx = await loadContext(db, job);
      const [cached] = await db
        .select({ id: contentDnas.id, matteChecked: contentDnas.matteChecked })
        .from(contentDnas)
        .where(eq(contentDnas.assetId, ctx.sourceAsset.id));
      // Rows from before engine 3 are analysed again once, for the subject matte.
      if (cached?.matteChecked) return { skip: true };
      const input: AnalyzeSrcInput = {
        mediaUrl: deps.storage.internalReadUrl(fromGsUri(ctx.sourceAsset.gcsPath)),
      };
      return { input };
    },

    async persist(tx, job, output) {
      const result = parseResult(AnalyzeSrcResult, output, 'analyze_src result');
      const ctx = await loadContext(tx, job);
      const storeMatte = async (contentId: string) => {
        if (!result.matteMp4Base64) return null;
        const ref = { bucket: deps.assetsBucket, key: `mattes/${contentId}.mp4` };
        await deps.storage.put(ref, Buffer.from(result.matteMp4Base64, 'base64'), 'video/mp4');
        return toGsUri(ref);
      };
      const [existing] = await tx
        .select({ id: contentDnas.id })
        .from(contentDnas)
        .where(eq(contentDnas.assetId, ctx.sourceAsset.id));
      if (existing) {
        // Re-analysed for the matte only: keep the ContentDNA the planner already labelled.
        await tx
          .update(contentDnas)
          .set({ mattePath: await storeMatte(existing.id), matteChecked: true })
          .where(eq(contentDnas.id, existing.id));
        return;
      }
      const [row] = await tx
        .insert(contentDnas)
        .values({
          workspaceId: ctx.project.workspaceId,
          assetId: ctx.sourceAsset.id,
          schemaVersion: 1,
          data: result.contentDna,
        })
        .returning();
      if (!row) throw new Error('insert content_dna returned no row');
      const frames = await storeFrames(deps, `frames/content/${row.id}`, result.frames);
      await tx
        .update(contentDnas)
        .set({ frames, mattePath: await storeMatte(row.id), matteChecked: true })
        .where(eq(contentDnas.id, row.id));
    },
  };
}

async function styleAndContent(db: DbOrTx, ctx: JobContext) {
  const [style] = ctx.reference.styleDnaId
    ? await db.select().from(styleDnas).where(eq(styleDnas.id, ctx.reference.styleDnaId))
    : [];
  const [content] = await db
    .select()
    .from(contentDnas)
    .where(eq(contentDnas.assetId, ctx.sourceAsset.id));
  if (!style || !content) {
    throw new JobError({
      code: 'ANALYSIS_MISSING',
      message: 'StyleDNA or ContentDNA missing.',
      retryable: false,
    });
  }
  return { style, content };
}

type TrackRow = typeof musicTracks.$inferSelect;
const songKey = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The music the planner works with (engine 7). In `match` mode, a library track that is the
 * reference's own song (named by fingerprint, or by the video model) is used as the chosen track,
 * from the point in the song where the reference's music starts: the creator uploaded it, so
 * they hold the rights. Otherwise the planner composes, then falls back to the library.
 */
export async function planMusicInput(
  db: DbOrTx,
  workspaceId: string,
  choiceValue: unknown,
  style: StyleDNA,
  timeline: { music?: { title: string | null; artist: string | null } | null } | null,
): Promise<PlanInput['music']> {
  const parsed = MusicChoice.safeParse(choiceValue);
  const choice: MusicChoice = parsed.success ? parsed.data : { mode: 'match' };
  if (choice.mode === 'instagram' || choice.mode === 'none') {
    return { mode: choice.mode, track: null, library: [] };
  }
  const tracks = await db
    .select()
    .from(musicTracks)
    .where(eq(musicTracks.workspaceId, workspaceId))
    .orderBy(desc(musicTracks.createdAt))
    .limit(50);
  const match = style.music !== 'unknown' ? style.music.match : undefined;
  const song = match ?? (timeline?.music?.title ? timeline.music : null);
  const isSong = (t: TrackRow) =>
    Boolean(song?.title) &&
    songKey(t.title) === songKey(song?.title) &&
    (!t.artist || !song?.artist || songKey(t.artist) === songKey(song.artist));
  const toPlan = (t: TrackRow): PlanTrack => ({
    id: t.id,
    title: t.title,
    durationSec: t.durationSec,
    bpm: t.bpm,
    offsetSec: isSong(t) ? (match?.offsetSec ?? null) : null,
  });
  if (choice.mode === 'track') {
    const picked = tracks.find((t) => t.id === choice.trackId);
    if (picked) return { mode: 'track', track: toPlan(picked), library: [] };
  }
  const same = tracks.find((t) => t.source === 'upload' && isSong(t));
  if (same) return { mode: 'track', track: toPlan(same), library: [] };
  return { mode: 'match', track: null, library: tracks.map(toPlan) };
}

/** Internal URL of the plan's music track, when it is in this workspace's library. */
async function musicUrl(
  db: DbOrTx,
  deps: StageDeps,
  workspaceId: string,
  trackId: string | undefined,
): Promise<string | null> {
  if (!trackId || !/^[0-9a-f-]{36}$/.test(trackId)) return null;
  const [track] = await db
    .select()
    .from(musicTracks)
    .where(and(eq(musicTracks.workspaceId, workspaceId), eq(musicTracks.id, trackId)));
  return track ? deps.storage.internalReadUrl(fromGsUri(track.gcsPath)) : null;
}

/** plan: vision labels, story beats and the EditPlan (planner worker). */
export function planStage(deps: StageDeps): StageHooks {
  const { db } = deps;
  const url = (frames: StoredFrame[]) =>
    frames.map((f) => deps.storage.internalReadUrl(fromGsUri(f.gcsPath)));
  return {
    async prepare(job) {
      const ctx = await loadContext(db, job);
      const { style, content } = await styleAndContent(db, ctx);
      const models = await db.select().from(aiModels).where(eq(aiModels.enabled, true));
      const [user] = await db.select().from(users).where(eq(users.id, ctx.project.createdBy));
      const input: PlanInput = {
        styleDna: style.data,
        contentDna: content.data,
        referenceFrameUrls: url(style.frames),
        sourceFrameUrls: url(content.frames),
        models: models.map((m) => ({ role: m.role, priority: m.priority, modelId: m.modelId })),
        captionScript: user?.captionScript ?? 'latn',
        judgeStyle: !style.judged,
        // Engine 1 watches the reference once; later generations reuse its timeline.
        referenceVideoUrl: style.timeline
          ? null
          : deps.storage.internalReadUrl(fromGsUri(ctx.referenceAsset.gcsPath)),
        referenceTimeline: style.timeline ?? null,
        instagramHandle: ctx.project.instagramHandle ?? null,
        subjectMatte: content.mattePath !== null,
        music: await planMusicInput(
          db,
          ctx.project.workspaceId,
          ctx.project.music,
          style.data,
          style.timeline ?? null,
        ),
      };
      return { input };
    },

    async persist(tx, job, output) {
      const result = parseResult(PlanResult, output, 'plan result');
      const ctx = await loadContext(tx, job);
      const { style, content } = await styleAndContent(tx, ctx);
      // Generated stickers (engine 4) go to the assets bucket, keyed by generation.
      for (const a of result.assets) {
        await deps.storage.put(
          generatedAssetRef(deps, job.generationId, a.id),
          Buffer.from(a.pngBase64, 'base64'),
          'image/png',
        );
        // Its moving clip (image-to-video), next to the still the renderer falls back to.
        if (a.mp4Base64) {
          await deps.storage.put(
            generatedAssetRef(deps, job.generationId, a.id, 'mp4'),
            Buffer.from(a.mp4Base64, 'base64'),
            'video/mp4',
          );
        }
      }
      // A track composed for this Reel joins the workspace's music library.
      let editPlan = result.editPlan;
      if (result.generatedMusic && editPlan.music?.trackId === 'generated') {
        const gm = result.generatedMusic;
        const id = uuidv7();
        const ref = {
          bucket: deps.assetsBucket,
          key: `music/${ctx.project.workspaceId}/${id}.m4a`,
        };
        await deps.storage.put(ref, Buffer.from(gm.audioBase64, 'base64'), 'audio/mp4');
        await tx.insert(musicTracks).values({
          id,
          workspaceId: ctx.project.workspaceId,
          source: 'generated',
          title: gm.title,
          licence: `Original track composed for this workspace with ${gm.modelId}.`,
          bpm: style.data.music !== 'unknown' ? style.data.music.bpm : null,
          durationSec: gm.durationSec,
          gcsPath: toGsUri(ref),
        });
        editPlan = { ...editPlan, music: { ...editPlan.music, trackId: id } };
      } else if (editPlan.music?.trackId === 'generated') {
        // The planner meant a composed track that did not arrive: render without music.
        editPlan = { ...editPlan, music: undefined };
      }
      await tx.update(generations).set({ editPlan }).where(eq(generations.id, job.generationId));
      if (!style.timeline && result.referenceTimeline) {
        await tx
          .update(styleDnas)
          .set({ timeline: result.referenceTimeline })
          .where(eq(styleDnas.id, style.id));
      }
      if (!style.judged && result.aiCalls.some((c) => c.role === 'vision' && c.ok)) {
        await tx
          .update(styleDnas)
          .set({ data: result.styleDna, judged: true })
          .where(eq(styleDnas.id, style.id));
      }
      if (content.data.beats.length === 0 && result.contentDna.beats.length > 0) {
        await tx
          .update(contentDnas)
          .set({ data: result.contentDna })
          .where(eq(contentDnas.id, content.id));
      }
      await recordAiCalls(tx, job.generationId, result.aiCalls);
    },

    async failed(job, failure) {
      await recordAiCalls(db, job.generationId, failure.aiCalls ?? []);
    },
  };
}

/** render: FFmpeg render of the EditPlan to the renders bucket (render worker). */
export function renderStage(deps: StageDeps): StageHooks {
  const { db } = deps;
  const outputKey = (ctx: JobContext) => `${ctx.project.workspaceId}/${ctx.generation.id}.mp4`;
  return {
    async prepare(job) {
      const ctx = await loadContext(db, job);
      const plan = ctx.generation.editPlan;
      if (!plan)
        throw new JobError({
          code: 'PLAN_MISSING',
          message: 'No EditPlan to render.',
          retryable: false,
        });
      const { style, content } = await styleAndContent(db, ctx);
      const lut = plan.color?.lut3d;
      const upload = await deps.storage.createResumableUpload(
        { bucket: deps.rendersBucket, key: outputKey(ctx) },
        { contentType: 'video/mp4', ttlSec: 60 * 60 },
      );
      const input: RenderInput = {
        // Only the source and its derived files: the reference never reaches the renderer.
        sourceUrl: deps.storage.internalReadUrl(fromGsUri(ctx.sourceAsset.gcsPath)),
        editPlan: plan,
        faceTrack: content.data.faceTrack ?? [],
        lutUrl: lut ? deps.storage.internalReadUrl(fromGsUri(lut)) : null,
        musicUrl: await musicUrl(db, deps, ctx.project.workspaceId, plan.music?.trackId),
        assetUrls: Object.fromEntries(
          [
            ...(plan.overlays ?? []).flatMap((o) => (o.type === 'sticker' ? [o.assetId] : [])),
            ...(plan.backgrounds ?? []).map((b) => b.assetId),
            ...(plan.broll ?? []).map((b) => b.assetId),
          ].map((id) => [
            id,
            deps.storage.internalReadUrl(generatedAssetRef(deps, ctx.generation.id, id)),
          ]),
        ),
        clipUrls: Object.fromEntries(
          [...(plan.backgrounds ?? []), ...(plan.broll ?? [])]
            .filter((b) => b.animated)
            .map((b) => [
              b.assetId,
              deps.storage.internalReadUrl(
                generatedAssetRef(deps, ctx.generation.id, b.assetId, 'mp4'),
              ),
            ]),
        ),
        matteUrl:
          (plan.backgrounds?.length ||
            plan.overlays?.some((o) => o.type === 'title' && o.behind)) &&
          content.mattePath
            ? deps.storage.internalReadUrl(fromGsUri(content.mattePath))
            : null,
        captionStyle: captionStyleFor(style.data.captions),
        outputUploadUrl: upload.uploadUrl,
      };
      return { input };
    },

    async persist(tx, job, output) {
      const result = parseResult(RenderResult, output, 'render result');
      const ctx = await loadContext(tx, job);
      const [asset] = await tx
        .insert(assets)
        .values({
          workspaceId: ctx.project.workspaceId,
          kind: 'render',
          gcsPath: toGsUri({ bucket: deps.rendersBucket, key: outputKey(ctx) }),
          bytes: result.bytes,
          durationSec: result.durationSec,
          width: result.width,
          height: result.height,
          fps: result.fps,
          status: 'ready',
        })
        .returning();
      if (!asset) throw new Error('insert render asset returned no row');
      await tx
        .update(generations)
        .set({ outputAssetId: asset.id })
        .where(eq(generations.id, job.generationId));
    },
  };
}

/** Hooks for every pipeline stage. */
export function stageHooks(deps: StageDeps): Partial<Record<JobType, StageHooks>> {
  return {
    analyze_ref: analyzeRefStage(deps),
    analyze_src: analyzeSrcStage(deps),
    plan: planStage(deps),
    render: renderStage(deps),
  };
}
