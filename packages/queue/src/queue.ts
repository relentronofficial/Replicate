import { jobEvents, jobs, type Database } from '@replicut/db';
import {
  JobType,
  PHASE_OF_JOB,
  STAGE_PROGRESS,
  labelFor,
  type JobFailure,
  type ProgressEvent,
} from '@replicut/schemas';
import { and, eq, sql } from 'drizzle-orm';

export type Job = typeof jobs.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DbOrTx = Database | Tx;

/** Postgres channel carrying ProgressEvent JSON for the api's SSE streams (PRD 5.2). */
export const PROGRESS_CHANNEL = 'job_progress';

export interface QueueOptions {
  /** Deliveries per job before it fails for good (PRD 5.2: 3). */
  maxAttempts?: number;
  /** Delay before retry number `attempt` (1-based). Default 2^attempt seconds. */
  backoffMs?: (attempt: number) => number;
  /** How long a running job may hold its lock before the sweeper takes it back. */
  lockSec?: (type: JobType) => number;
}

/** PRD 5.1 worker timeouts: analyze 30 min, plan 10 min, render 60 min. */
const DEFAULT_LOCK_SEC: Record<JobType, number> = {
  analyze_ref: 30 * 60,
  analyze_src: 30 * 60,
  plan: 10 * 60,
  render: 60 * 60,
  score: 30 * 60,
};

export type FailOutcome = 'retrying' | 'failed' | 'stale';

/**
 * Durable job queue on the `jobs` table.
 *
 * Idempotency (PRD 5.2): a job only starts by moving `queued → running` in one UPDATE, and only
 * the attempt that started it can finish it. A duplicate delivery of the same job finds it no
 * longer queued and does nothing.
 */
export class JobQueue {
  readonly maxAttempts: number;
  private readonly backoffMs: (attempt: number) => number;
  private readonly lockSec: (type: JobType) => number;

  constructor(
    private readonly db: Database,
    opts: QueueOptions = {},
  ) {
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.backoffMs = opts.backoffMs ?? ((attempt) => 2 ** attempt * 1000);
    this.lockSec = opts.lockSec ?? ((type) => DEFAULT_LOCK_SEC[type]);
  }

  async enqueue(tx: DbOrTx, job: { generationId: string; type: JobType }): Promise<Job> {
    const [row] = await tx.insert(jobs).values(job).returning();
    if (!row) throw new Error('enqueue returned no row');
    return row;
  }

  /**
   * Starts the oldest due job, skipping jobs another dispatcher is starting (SKIP LOCKED).
   * Returns null when nothing is due.
   */
  async claimNext(): Promise<Job | null> {
    const [job] = await this.db
      .update(jobs)
      .set(this.startColumns())
      .where(
        eq(
          jobs.id,
          sql`(select id from ${jobs}
               where status = 'queued' and run_after <= now()
               order by run_after, created_at
               limit 1
               for update skip locked)`,
        ),
      )
      .returning();
    return job ?? null;
  }

  /**
   * Moves a due job from queued to running and bumps its attempt. Returns null if the job is not
   * queued (already running or finished): a redelivered task does nothing.
   */
  async start(jobId: string): Promise<Job | null> {
    const [job] = await this.db
      .update(jobs)
      .set(this.startColumns())
      .where(and(eq(jobs.id, jobId), eq(jobs.status, 'queued'), sql`${jobs.runAfter} <= now()`))
      .returning();
    return job ?? null;
  }

  /** Marks the job succeeded. Returns false if this attempt no longer owns the job. */
  async succeed(tx: DbOrTx, job: Job): Promise<boolean> {
    const rows = await tx
      .update(jobs)
      .set({ status: 'succeeded', progress: 100, lockedUntil: null })
      .where(and(eq(jobs.id, job.id), eq(jobs.status, 'running'), eq(jobs.attempt, job.attempt)))
      .returning({ id: jobs.id });
    return rows.length === 1;
  }

  /**
   * Records a failed attempt: requeues with backoff while attempts remain and the failure is
   * retryable, otherwise marks the job failed.
   */
  async fail(tx: DbOrTx, job: Job, failure: JobFailure): Promise<FailOutcome> {
    const lastError = `${failure.code}: ${failure.message}`.slice(0, 500);
    const retry = failure.retryable && job.attempt < this.maxAttempts;
    const rows = await tx
      .update(jobs)
      .set(
        retry
          ? {
              status: 'queued',
              lastError,
              lockedUntil: null,
              runAfter: sql`now() + make_interval(secs => ${this.backoffMs(job.attempt) / 1000}::double precision)`,
            }
          : { status: 'failed', lastError, lockedUntil: null },
      )
      .where(and(eq(jobs.id, job.id), eq(jobs.status, 'running'), eq(jobs.attempt, job.attempt)))
      .returning({ id: jobs.id });
    if (rows.length === 0) return 'stale';
    return retry ? 'retrying' : 'failed';
  }

  /**
   * Stuck-job sweeper (PRD 5.2): running jobs whose lock expired (worker died, dispatcher
   * restarted) go back to the queue, or fail if they used all their attempts. Returns the jobs
   * that failed so the caller can fail their generations.
   */
  async sweep(): Promise<{ requeued: number; failed: Job[] }> {
    const requeued = await this.db
      .update(jobs)
      .set({
        status: 'queued',
        lockedUntil: null,
        lastError: 'LOCK_EXPIRED: worker did not finish in time',
      })
      .where(
        and(
          eq(jobs.status, 'running'),
          sql`${jobs.lockedUntil} < now()`,
          sql`${jobs.attempt} < ${this.maxAttempts}`,
        ),
      )
      .returning({ id: jobs.id });
    const failed = await this.db
      .update(jobs)
      .set({
        status: 'failed',
        lockedUntil: null,
        lastError: 'LOCK_EXPIRED: worker did not finish in time',
      })
      .where(
        and(
          eq(jobs.status, 'running'),
          sql`${jobs.lockedUntil} < now()`,
          sql`${jobs.attempt} >= ${this.maxAttempts}`,
        ),
      )
      .returning();
    return { requeued: requeued.length, failed };
  }

  /**
   * Records a progress step reported by a worker and broadcasts it. `pct` is progress within the
   * job; the event carries overall generation progress. Ignored if the job is not running.
   */
  async progress(jobId: string, step: string, pct: number): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [job] = await tx
        .update(jobs)
        .set({ step, progress: pct })
        .where(and(eq(jobs.id, jobId), eq(jobs.status, 'running')))
        .returning();
      if (!job) return false;
      await tx.insert(jobEvents).values({ jobId, step, pct });
      const [from, to] = STAGE_PROGRESS[job.type];
      await notify(tx, {
        type: 'progress',
        generationId: job.generationId,
        phase: PHASE_OF_JOB[job.type],
        step,
        pct: Math.round(from + ((to - from) * pct) / 100),
        label: labelFor(step),
      });
      return true;
    });
  }

  async get(jobId: string): Promise<Job | null> {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, jobId));
    return job ?? null;
  }

  /** Columns set when a job starts; the lock length depends on the row's own type. */
  private startColumns() {
    const lockSec = sql`case ${jobs.type} ${sql.join(
      JobType.options.map(
        (t) => sql`when ${t}::job_type then ${this.lockSec(t)}::double precision`,
      ),
      sql` `,
    )} end`;
    return {
      status: 'running' as const,
      attempt: sql`${jobs.attempt} + 1`,
      lastError: null,
      lockedUntil: sql`now() + make_interval(secs => (${lockSec}))`,
    };
  }
}

/** Publishes a ProgressEvent on PROGRESS_CHANNEL; delivered when the transaction commits. */
export async function notify(tx: DbOrTx, event: ProgressEvent): Promise<void> {
  await tx.execute(sql`select pg_notify(${PROGRESS_CHANNEL}, ${JSON.stringify(event)})`);
}
