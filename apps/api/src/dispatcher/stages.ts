import {
  aiCalls,
  assets,
  contentDnas,
  generations,
  projects,
  references,
  styleDnas,
  type Database,
  type StoredFrame,
} from '@replicut/db';
import type { DbOrTx, Job, StageHooks } from '@replicut/queue';
import { JobError } from '@replicut/queue';
import {
  AnalyzeRefResult,
  AnalyzeSrcResult,
  StyleDNA,
  type AiCallLog,
  type AnalyzeRefInput,
  type AnalyzeSrcInput,
  type JobType,
} from '@replicut/schemas';
import { and, eq } from 'drizzle-orm';
import { fromGsUri, toGsUri, type ObjectStorage } from '../storage/object-storage.js';

export interface StageDeps {
  db: Database;
  storage: ObjectStorage;
  /** Bucket for derived files: sampled frames, LUTs, renders. */
  assetsBucket: string;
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
        .select({ id: contentDnas.id })
        .from(contentDnas)
        .where(eq(contentDnas.assetId, ctx.sourceAsset.id));
      if (cached) return { skip: true };
      const input: AnalyzeSrcInput = {
        mediaUrl: deps.storage.internalReadUrl(fromGsUri(ctx.sourceAsset.gcsPath)),
      };
      return { input };
    },

    async persist(tx, job, output) {
      const result = parseResult(AnalyzeSrcResult, output, 'analyze_src result');
      const ctx = await loadContext(tx, job);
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
      await tx.update(contentDnas).set({ frames }).where(eq(contentDnas.id, row.id));
    },
  };
}

/** Hooks for every stage implemented so far; later roadmap tasks add the rest. */
export function stageHooks(deps: StageDeps): Partial<Record<JobType, StageHooks>> {
  return {
    analyze_ref: analyzeRefStage(deps),
    analyze_src: analyzeSrcStage(deps),
  };
}
