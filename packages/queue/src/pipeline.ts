import { generations, type Database } from '@replicut/db';
import {
  PHASE_OF_JOB,
  PIPELINE_STAGES,
  labelFor,
  type JobFailure,
  type JobType,
} from '@replicut/schemas';
import { and, eq, notInArray, sql } from 'drizzle-orm';
import { notify, type DbOrTx, type FailOutcome, type Job, type JobQueue } from './queue.js';

export type Generation = typeof generations.$inferSelect;

const TERMINAL = ['completed', 'failed', 'cancelled'] as const;

/** Stage that runs after `type`, or null when `type` is the last one. */
export function nextStage(type: JobType): JobType | null {
  const i = (PIPELINE_STAGES as readonly JobType[]).indexOf(type);
  return i >= 0 ? (PIPELINE_STAGES[i + 1] ?? null) : null;
}

/**
 * The generation state machine (PRD 5.2). The dispatcher calls these as jobs start, succeed or
 * fail; each change to a generation is one transaction that also publishes a ProgressEvent.
 */
export class Pipeline {
  constructor(
    private readonly db: Database,
    private readonly queue: JobQueue,
  ) {}

  /** Creates the next version of a project and queues its first stage. */
  async createGeneration(input: { workspaceId: string; projectId: string }): Promise<Generation> {
    return this.db.transaction(async (tx) => {
      // Serialise version numbers per project.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.projectId}))`);
      const [{ next } = { next: 1 }] = await tx
        .select({ next: sql<number>`coalesce(max(${generations.version}), 0) + 1` })
        .from(generations)
        .where(eq(generations.projectId, input.projectId));
      const [generation] = await tx
        .insert(generations)
        .values({ ...input, version: next, status: 'queued', trigger: 'initial' })
        .returning();
      if (!generation) throw new Error('insert generation returned no row');
      const first = PIPELINE_STAGES[0];
      await this.queue.enqueue(tx, { generationId: generation.id, type: first });
      await notify(tx, {
        type: 'progress',
        generationId: generation.id,
        phase: 'queued',
        step: 'queued',
        pct: 0,
        label: labelFor('queued'),
      });
      return generation;
    });
  }

  /** A job started: the generation enters that job's phase. */
  async jobStarted(job: Job): Promise<void> {
    await this.db
      .update(generations)
      .set({
        status: PHASE_OF_JOB[job.type],
        startedAt: sql`coalesce(${generations.startedAt}, now())`,
      })
      .where(
        and(eq(generations.id, job.generationId), notInArray(generations.status, [...TERMINAL])),
      );
  }

  /** A job succeeded: queue the next stage, or complete the generation after the last one. */
  async jobSucceeded(job: Job, persist?: (tx: DbOrTx) => Promise<void>): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await this.queue.succeed(tx, job))) return false;
      if (persist) await persist(tx);
      const next = nextStage(job.type);
      if (next) {
        await this.queue.enqueue(tx, { generationId: job.generationId, type: next });
        return true;
      }
      const [done] = await tx
        .update(generations)
        .set({ status: 'completed', completedAt: sql`now()` })
        .where(
          and(eq(generations.id, job.generationId), notInArray(generations.status, [...TERMINAL])),
        )
        .returning();
      if (done) {
        await notify(tx, {
          type: 'completed',
          generationId: done.id,
          phase: 'completed',
          pct: 100,
          label: labelFor('completed'),
          outputAssetId: done.outputAssetId,
        });
      }
      return true;
    });
  }

  /** A job attempt failed: retry, or fail the generation once attempts run out. */
  async jobFailed(job: Job, failure: JobFailure): Promise<FailOutcome> {
    return this.db.transaction(async (tx) => {
      const outcome = await this.queue.fail(tx, job, failure);
      if (outcome === 'failed') await failGeneration(tx, job.generationId, failure);
      return outcome;
    });
  }

  /** Runs the sweeper and fails the generations of jobs that ran out of attempts. */
  async sweep(): Promise<{ requeued: number; failed: number }> {
    const { requeued, failed } = await this.queue.sweep();
    for (const job of failed) {
      await this.db.transaction((tx) =>
        failGeneration(tx, job.generationId, {
          code: 'JOB_TIMEOUT',
          message: `The ${job.type} step did not finish in time.`,
          retryable: false,
        }),
      );
    }
    return { requeued, failed: failed.length };
  }
}

async function failGeneration(
  tx: DbOrTx,
  generationId: string,
  failure: JobFailure,
): Promise<void> {
  const [failed] = await tx
    .update(generations)
    .set({ status: 'failed', errorCode: failure.code, completedAt: sql`now()` })
    .where(and(eq(generations.id, generationId), notInArray(generations.status, [...TERMINAL])))
    .returning({ id: generations.id });
  if (failed) {
    await notify(tx, {
      type: 'failed',
      generationId,
      phase: 'failed',
      code: failure.code,
      message: labelFor('failed').en,
      label: labelFor('failed'),
    });
  }
}
