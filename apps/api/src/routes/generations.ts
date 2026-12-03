import {
  LOCAL_USER_ID,
  aiCalls,
  assets,
  generations,
  jobs,
  projects,
  references,
  styleDnas,
  type Database,
} from '@replicut/db';
import type { Pipeline } from '@replicut/queue';
import {
  CreateGenerationRequest,
  CreateProjectRequest,
  ReferenceTimeline,
  techniqueCounts,
  techniqueCoverage,
  EditPlan,
  STAGE_PROGRESS,
  labelFor,
  type DownloadResponse,
  type GenerationDto,
  type ProjectSummary,
  type ProgressEvent,
  type ProjectDto,
} from '@replicut/schemas';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ProblemError } from '../problem.js';
import { fromGsUri, type ObjectStorage } from '../storage/object-storage.js';
import type { ProgressHub } from '../progress/hub.js';

export interface GenerationDeps {
  db: Database;
  pipeline: Pipeline;
  hub: ProgressHub;
  /** Signs read URLs for finished Reels; omitted in tests that do not download. */
  storage?: ObjectStorage;
  /** SSE keep-alive interval. */
  heartbeatMs?: number;
}

type GenerationRow = typeof generations.$inferSelect;

const parse = <T extends z.ZodType>(schema: T, value: unknown): z.infer<T> => {
  const result = schema.safeParse(value);
  if (!result.success) throw ProblemError.fromZod(result.error);
  return result.data;
};
const params = <T extends z.ZodType>(schema: T, value: unknown): z.infer<T> => {
  const result = schema.safeParse(value);
  if (!result.success) throw new ProblemError(404, 'NOT_FOUND');
  return result.data;
};

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

export function registerGenerationRoutes(app: FastifyInstance, deps: GenerationDeps): void {
  const { db, pipeline, hub } = deps;
  const heartbeatMs = deps.heartbeatMs ?? 15_000;

  async function requireReadyAsset(wid: string, id: string, kind: 'reference' | 'source') {
    const [asset] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.workspaceId, wid), eq(assets.id, id)));
    if (!asset || asset.kind !== kind) {
      throw new ProblemError(422, 'VALIDATION_FAILED', `No ${kind} upload with id ${id}.`);
    }
    if (asset.status !== 'ready') {
      throw new ProblemError(
        409,
        'INVALID_STATE',
        `The ${kind} upload is ${asset.status}, not ready.`,
      );
    }
    return asset;
  }

  async function requireGeneration(wid: string, gid: string): Promise<GenerationRow> {
    const [row] = await db
      .select()
      .from(generations)
      .where(and(eq(generations.workspaceId, wid), eq(generations.id, gid)));
    if (!row) throw new ProblemError(404, 'NOT_FOUND', 'Generation not found.');
    return row;
  }

  /** Current step and overall percent, from the generation's latest job. */
  async function snapshot(row: GenerationRow): Promise<{ step: string | null; pct: number }> {
    if (row.status === 'completed') return { step: 'completed', pct: 100 };
    const [latest] = await db
      .select()
      .from(jobs)
      .where(eq(jobs.generationId, row.id))
      .orderBy(desc(jobs.createdAt))
      .limit(1);
    if (!latest) return { step: null, pct: 0 };
    const [from, to] = STAGE_PROGRESS[latest.type];
    return {
      step: latest.step ?? (row.status === 'queued' ? 'queued' : null),
      pct: Math.round(from + ((to - from) * latest.progress) / 100),
    };
  }

  /** The reference's decomposed timeline, trimmed for the page. */
  async function breakdown(
    projectId: string,
    editPlan: unknown,
  ): Promise<GenerationDto['referenceBreakdown']> {
    const [found] = await db
      .select({ timeline: styleDnas.timeline })
      .from(projects)
      .innerJoin(references, eq(references.id, projects.referenceId))
      .innerJoin(styleDnas, eq(styleDnas.id, references.styleDnaId))
      .where(eq(projects.id, projectId));
    const parsed = ReferenceTimeline.safeParse(found?.timeline);
    if (!parsed.success) return null;
    const t = parsed.data;
    const plan = EditPlan.safeParse(editPlan);
    return {
      summary: t.summary,
      coverage: plan.success ? techniqueCoverage(t, plan.data) : null,
      techniques: techniqueCounts(t),
      events: t.events.map(({ at, until, technique, description, text }) => ({
        at,
        until,
        technique,
        description,
        text,
      })),
    };
  }

  async function toDto(row: GenerationRow): Promise<GenerationDto> {
    const { step, pct } = await snapshot(row);
    const [cost] = await db
      .select({ usd: sql<string | null>`sum(${aiCalls.costUsd})` })
      .from(aiCalls)
      .where(eq(aiCalls.generationId, row.id));
    return {
      id: row.id,
      projectId: row.projectId,
      version: row.version,
      status: row.status,
      step,
      pct,
      errorCode: row.errorCode,
      aiCostUsd: Number(cost?.usd ?? 0),
      createdAt: row.createdAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      referenceBreakdown: await breakdown(row.projectId, row.editPlan),
    };
  }

  /** The event a newly connected SSE client gets first: where the generation is now. */
  async function currentEvent(row: GenerationRow): Promise<ProgressEvent> {
    if (row.status === 'completed') {
      return {
        type: 'completed',
        generationId: row.id,
        phase: 'completed',
        pct: 100,
        label: labelFor('completed'),
        outputAssetId: row.outputAssetId,
      };
    }
    if (row.status === 'failed' || row.status === 'cancelled') {
      return {
        type: 'failed',
        generationId: row.id,
        phase: 'failed',
        code: row.errorCode ?? 'CANCELLED',
        message: labelFor('failed').en,
        label: labelFor('failed'),
      };
    }
    const { step, pct } = await snapshot(row);
    return {
      type: 'progress',
      generationId: row.id,
      phase: row.status,
      step: step ?? 'queued',
      pct,
      label: labelFor(step ?? 'queued'),
    };
  }

  /** PRD 9.2: create a project from a ready reference and source upload. */
  app.post('/v1/workspaces/:wid/projects', async (req, reply) => {
    const { wid } = params(z.object({ wid: z.uuid() }), req.params);
    const body = parse(CreateProjectRequest, req.body);
    const reference = await requireReadyAsset(wid, body.referenceAssetId, 'reference');
    const source = await requireReadyAsset(wid, body.sourceAssetId, 'source');

    const project = await db.transaction(async (tx) => {
      const [ref] = await tx
        .insert(references)
        .values({ workspaceId: wid, assetId: reference.id })
        .returning();
      if (!ref) throw new Error('insert reference returned no row');
      const [row] = await tx
        .insert(projects)
        .values({
          workspaceId: wid,
          title: body.title ?? null,
          instagramHandle: body.instagramHandle ?? null,
          referenceId: ref.id,
          sourceAssetId: source.id,
          createdBy: LOCAL_USER_ID,
        })
        .returning();
      if (!row) throw new Error('insert project returned no row');
      return row;
    });
    const dto: ProjectDto = {
      id: project.id,
      title: project.title,
      referenceId: project.referenceId,
      referenceAssetId: reference.id,
      sourceAssetId: source.id,
      createdAt: project.createdAt.toISOString(),
    };
    return reply.code(201).send(dto);
  });

  /** PRD 9.2: projects, newest first, each with its latest generation. */
  app.get('/v1/workspaces/:wid/projects', async (req) => {
    const { wid } = params(z.object({ wid: z.uuid() }), req.params);
    const rows = await db
      .select()
      .from(projects)
      .where(eq(projects.workspaceId, wid))
      .orderBy(desc(projects.createdAt))
      .limit(50);
    const gens = rows.length
      ? await db
          .select()
          .from(generations)
          .where(
            inArray(
              generations.projectId,
              rows.map((p) => p.id),
            ),
          )
          .orderBy(desc(generations.version))
      : [];
    const list: ProjectSummary[] = rows.map((p) => {
      const g = gens.find((x) => x.projectId === p.id);
      return {
        id: p.id,
        title: p.title,
        createdAt: p.createdAt.toISOString(),
        latest: g
          ? { id: g.id, version: g.version, status: g.status, errorCode: g.errorCode }
          : null,
      };
    });
    return list;
  });

  /** PRD 9.2: a short-lived URL for the finished Reel (the north-star download signal). */
  app.post('/v1/workspaces/:wid/generations/:gid/download', async (req) => {
    const { wid, gid } = params(z.object({ wid: z.uuid(), gid: z.uuid() }), req.params);
    const row = await requireGeneration(wid, gid);
    if (row.status !== 'completed' || !row.outputAssetId || !deps.storage) {
      throw new ProblemError(409, 'INVALID_STATE', 'The Reel is not ready yet.');
    }
    const [asset] = await db.select().from(assets).where(eq(assets.id, row.outputAssetId));
    if (!asset) throw new ProblemError(404, 'NOT_FOUND', 'Rendered file not found.');
    const ttlSec = 10 * 60;
    req.log.info({ generationId: gid }, 'reel downloaded');
    const res: DownloadResponse = {
      url: await deps.storage.createReadUrl(fromGsUri(asset.gcsPath), ttlSec),
      expiresAt: new Date(Date.now() + ttlSec * 1000).toISOString(),
      bytes: asset.bytes,
    };
    return res;
  });

  /** PRD 9.2: start a new version; returns 202 while the pipeline runs. */
  app.post('/v1/workspaces/:wid/projects/:pid/generations', async (req, reply) => {
    const { wid, pid } = params(z.object({ wid: z.uuid(), pid: z.uuid() }), req.params);
    parse(CreateGenerationRequest, req.body ?? {});
    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.workspaceId, wid), eq(projects.id, pid)));
    if (!project) throw new ProblemError(404, 'NOT_FOUND', 'Project not found.');
    const generation = await pipeline.createGeneration({ workspaceId: wid, projectId: pid });
    return reply.code(202).send(await toDto(generation));
  });

  /** PRD 9.2: status, step and progress; the polling fallback for SSE. */
  app.get('/v1/workspaces/:wid/generations/:gid', async (req) => {
    const { wid, gid } = params(z.object({ wid: z.uuid(), gid: z.uuid() }), req.params);
    return toDto(await requireGeneration(wid, gid));
  });

  /** PRD 9.2/9.3: Server-Sent Events stream of progress, ending with completed or failed. */
  app.get('/v1/workspaces/:wid/generations/:gid/events', async (req, reply) => {
    const { wid, gid } = params(z.object({ wid: z.uuid(), gid: z.uuid() }), req.params);
    const row = await requireGeneration(wid, gid);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    let closed = false;
    const write = (event: ProgressEvent) => {
      if (closed) return;
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      if (event.type !== 'progress') close();
    };
    // Subscribe before reading the current state so no event is lost; live events that arrive
    // while the snapshot is read wait in `pending` and are sent after it, unless they are older.
    let pending: ProgressEvent[] | null = [];
    const unsubscribe = hub.subscribe(gid, (event) => {
      if (pending) pending.push(event);
      else write(event);
    });
    const heartbeat = setInterval(() => res.write(': ping\n\n'), heartbeatMs);
    function close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    }
    req.raw.on('close', close);

    const first = await currentEvent(
      TERMINAL.has(row.status) ? row : await requireGeneration(wid, gid),
    );
    write(first);
    const firstPct = first.type === 'progress' ? first.pct : 100;
    for (const event of pending) {
      if (event.type !== 'progress' || event.pct > firstPct) write(event);
    }
    pending = null;
  });
}
