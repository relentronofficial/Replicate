import { setTimeout as sleep } from 'node:timers/promises';
import { JobFailure, type JobDelivery, type JobType } from '@replicut/schemas';
import type { Pipeline } from './pipeline.js';
import type { DbOrTx, Job, JobQueue } from './queue.js';

export type ReportProgress = (step: string, pct: number) => Promise<void>;

/**
 * Runs one job and resolves with the worker's result (passed to the stage's `persist`).
 * Throw (ideally a JobError) on failure.
 */
export type JobHandler = (
  job: Job,
  reportProgress: ReportProgress,
  input: Record<string, unknown>,
) => Promise<unknown>;

/** How a stage gets its input and saves its result; the database side of a worker. */
export interface StageHooks {
  /** Input for the worker, or `skip` when the stage's result already exists (a cache hit). */
  prepare(job: Job): Promise<{ input: Record<string, unknown> } | { skip: true }>;
  /** Saves the worker's result, in the transaction that marks the job succeeded. */
  persist(tx: DbOrTx, job: Job, output: unknown): Promise<void>;
  /** Optional: records what a failed attempt left behind (e.g. its model calls). */
  failed?(job: Job, failure: JobFailure): Promise<void>;
}

/** A failure with a stable code; `retryable: false` fails the generation at once. */
export class JobError extends Error {
  constructor(readonly failure: JobFailure) {
    super(`${failure.code}: ${failure.message}`);
  }
}

export interface DispatcherOptions {
  /** Idle wait between polls when no job is due. */
  pollMs?: number;
  /** Jobs run at the same time. */
  concurrency?: number;
  /** How often the stuck-job sweeper runs (PRD 5.2: every 5 min). */
  sweepMs?: number;
  log?: (msg: string, data?: Record<string, unknown>) => void;
  /** Input and persistence per stage; stages without hooks get `{}` and save nothing. */
  hooks?: Partial<Record<JobType, StageHooks>>;
}

/**
 * Local stand-in for Cloud Tasks (PRD 5.1): claims due jobs and hands each to the handler for its
 * type, then advances the pipeline. Only the type of `handlers` knows about workers, so moving to
 * Cloud Tasks push only swaps this class.
 */
export class Dispatcher {
  private running = false;
  private loops: Promise<void>[] = [];
  private sweepTimer: NodeJS.Timeout | undefined;
  private readonly pollMs: number;
  private readonly concurrency: number;
  private readonly sweepMs: number;
  private readonly log: NonNullable<DispatcherOptions['log']>;
  private readonly hooks: Partial<Record<JobType, StageHooks>>;

  constructor(
    private readonly queue: JobQueue,
    private readonly pipeline: Pipeline,
    private readonly handlers: Partial<Record<JobType, JobHandler>>,
    opts: DispatcherOptions = {},
  ) {
    this.pollMs = opts.pollMs ?? 500;
    this.concurrency = opts.concurrency ?? 4;
    this.sweepMs = opts.sweepMs ?? 5 * 60 * 1000;
    this.log = opts.log ?? (() => {});
    this.hooks = opts.hooks ?? {};
  }

  /** Claims and runs one due job. Returns false when nothing was due. */
  async runOnce(): Promise<boolean> {
    const job = await this.queue.claimNext();
    if (!job) return false;
    await this.run(job);
    return true;
  }

  /**
   * Push-style delivery of one job by id, as Cloud Tasks does. A job that is not queued (already
   * running or done) is skipped, so duplicate deliveries run the work once.
   */
  async deliver(jobId: string): Promise<'ran' | 'skipped'> {
    const job = await this.queue.start(jobId);
    if (!job) return 'skipped';
    await this.run(job);
    return 'ran';
  }

  /** Runs due jobs until nothing is due (handy in tests). Returns how many ran. */
  async drain(): Promise<number> {
    let n = 0;
    while (await this.runOnce()) n++;
    return n;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loops = Array.from({ length: this.concurrency }, () => this.loop());
    this.sweepTimer = setInterval(() => {
      this.pipeline
        .sweep()
        .then((r) => {
          if (r.requeued || r.failed) this.log('sweeper', r);
        })
        .catch((err: unknown) => this.log('sweeper failed', { error: String(err) }));
    }, this.sweepMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    clearInterval(this.sweepTimer);
    await Promise.all(this.loops);
  }

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        if (!(await this.runOnce())) await sleep(this.pollMs);
      } catch (err) {
        this.log('dispatch loop error', { error: String(err) });
        await sleep(this.pollMs);
      }
    }
  }

  private async run(job: Job): Promise<void> {
    const handler = this.handlers[job.type];
    await this.pipeline.jobStarted(job);
    this.log('job started', { jobId: job.id, type: job.type, attempt: job.attempt });
    try {
      const hooks = this.hooks[job.type];
      const prepared = hooks ? await hooks.prepare(job) : { input: {} };
      if ('skip' in prepared) {
        await this.pipeline.jobSucceeded(job);
        this.log('job skipped (result exists)', { jobId: job.id, type: job.type });
        return;
      }
      if (!handler) {
        throw new JobError({
          code: 'NO_HANDLER',
          message: `No worker handles ${job.type}.`,
          retryable: false,
        });
      }
      const output = await handler(
        job,
        async (step, pct) => {
          await this.queue.progress(job.id, step, pct);
        },
        prepared.input,
      );
      await this.pipeline.jobSucceeded(
        job,
        hooks ? (tx) => hooks.persist(tx, job, output) : undefined,
      );
      this.log('job succeeded', { jobId: job.id, type: job.type });
    } catch (err) {
      const failure =
        err instanceof JobError
          ? err.failure
          : { code: 'WORKER_ERROR', message: String(err).slice(0, 500), retryable: true };
      const outcome = await this.pipeline.jobFailed(job, failure);
      await this.hooks[job.type]?.failed?.(job, failure).catch((e: unknown) => {
        this.log('failure hook error', { jobId: job.id, error: String(e) });
      });
      this.log('job failed', { jobId: job.id, type: job.type, code: failure.code, outcome });
    }
  }
}

/**
 * Handler that POSTs the job to a worker's `/internal/jobs/:type` endpoint (the shape Cloud Tasks
 * pushes, PRD 9.2). The worker reports progress to `progressUrl` and answers 2xx when done, or an
 * error status with a JobFailure body.
 */
export function httpJobHandler(opts: {
  workerUrl: string;
  /** Base of the dispatcher's progress callback, e.g. http://dispatcher:4100. */
  callbackUrl: string;
  timeoutMs: number;
}): JobHandler {
  return async (job, _report, input) => {
    const delivery: JobDelivery = {
      jobId: job.id,
      generationId: job.generationId,
      type: job.type,
      attempt: job.attempt,
      progressUrl: `${opts.callbackUrl}/internal/jobs/${job.id}/progress`,
      input,
    };
    let res: Response;
    try {
      res = await fetch(`${opts.workerUrl}/internal/jobs/${job.type}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(delivery),
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (err) {
      throw new JobError({
        code: 'WORKER_UNREACHABLE',
        message: String(err).slice(0, 500),
        retryable: true,
      });
    }
    if (res.ok) return res.json().catch(() => null);
    const body: unknown = await res.json().catch(() => null);
    const parsed = JobFailure.safeParse(body);
    throw new JobError(
      parsed.success
        ? parsed.data
        : { code: 'WORKER_ERROR', message: `HTTP ${res.status}`, retryable: res.status >= 500 },
    );
  };
}
