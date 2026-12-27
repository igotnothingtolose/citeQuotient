import {
  JOB_NAMES,
  JOB_RETENTION,
  JOB_RETRIES,
  MONITOR_EVERY_SECONDS,
  QUEUE_PREFIX,
  QUEUES,
  type EmailEvent,
  type QueueName,
  type SlackLost,
} from '@cq/core';
import { recordDeadLetter, type QueueSnapshot } from '@cq/db/pipeline';
import type { PaymentEvent } from '@cq/payments';
import { DelayedError, Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { extractAnswer, pollBatches, recompute, submitBatch } from './extract/extract';
import { NO_MODELS, type ExtractDeps, type ExtractionModels } from './extract/project';
import { computeDue, estimateNoise, type MetricsDeps } from './metrics/metrics';
import { collectTask } from './pipeline/collect';
import type { CollectJobData, Enqueue, ExtractJobData, NewJob, PipelineContext } from './pipeline/context';
import { monitor, type QueueOps } from './pipeline/monitor';
import { RECOVER_EVERY_MS, SWEEP_EVERY_MS, recoverFailedPingbacks, sweep } from './pipeline/recovery';
import { checksDue } from './pipeline/schedule';
import { submitDue } from './pipeline/submit';

export { QUEUE_PREFIX };

/** Concurrency per queue, sized for the service each one calls (SP-08). */
export const CONCURRENCY = {
  /** One task_post at a time, so claims never race; each carries up to 100 tasks. */
  submit: 1,
  /** task_get calls in parallel; DataForSEO allows 2,000 calls a minute. */
  collect: 10,
  /**
   * Answers extracted at once; each makes at most two LLM calls in real time (SP-19) and mostly waits
   * for them. An audit's 240 answers are read within minutes of coming in (step 10).
   */
  extract: 12,
  /** One scheduled job at a time: a project's week is computed by one worker. */
  metrics: 1,
  /**
   * Pages from many sites at once; each site is asked once per page. Three of the places are for step
   * 12's pages, sites and briefs, which can take a minute, so guided setup never waits behind them.
   */
  fetch: 8,
  /**
   * Looks for audits and client reports with something due, and what became of the reports' emails. A
   * look that finds an audit to prepare or score, or a report to make, holds its slot until that is
   * done, while the next looks go on (steps 10 and 13).
   */
  report: 20,
  /**
   * The founders' figures, the looks for checks to judge and alerts to send, and Slack's word that our app
   * was removed: a look that sends a hundred emails holds up none of the others (step 14).
   */
  alert: 5,
  /**
   * The looks for payment pages to open and to follow, for invoices to write and to print, for emails to
   * send, for copies of data and books to make and for workspaces to delete, and Razorpay's messages: one
   * that takes minutes, or waits for an answer of Razorpay, the PDF service or the mail service, holds up
   * none of the others (step 15).
   */
  'billing-sync': 10,
} as const satisfies Record<QueueName, number>;

/** The queues a processor works. */
export const PROCESSED_QUEUES = Object.keys(CONCURRENCY) as QueueName[];

/** A repeatable job's timing: every so many milliseconds, or a cron pattern in UTC. */
export type ScheduleTiming = { readonly every: number } | { readonly pattern: string };

/** How often the setup job looks for guided setup's requests. */
export const SETUP_EVERY_MS = 2_000;
/** How often the screenshot job looks for requests from the evidence card (step 09). */
export const SCREENSHOTS_EVERY_MS = 5_000;
/** How often the worker looks for the pages, sites and briefs asked for by source gaps (step 12). */
export const SOURCE_WORK_EVERY_MS = 3_000;
/** How often the audit job looks for audits with something due (step 10): the clock of the 10 minutes. */
export const AUDITS_EVERY_MS = 3_000;
/** How often the worker looks for client reports with something due: 9:00 is 9:00 (step 13; F6-06). */
export const REPORTS_EVERY_MS = 15_000;
/** How often the worker looks for checks to judge and alerts to send (step 14 section 4.1). */
export const ALERTS_EVERY_MS = 30_000;

/** How often the worker looks for payment pages to open and to follow: an Owner waits for one (step 15). */
export const BILLING_EVERY_MS = 3_000;
/** How often the worker looks for payments without an invoice, and for invoices without a PDF (step 15). */
export const PAPERS_EVERY_MS = 5_000;
/** How often the worker looks for workspaces whose day of deletion has come (step 15). */
export const CLOSING_EVERY_MS = 5 * 60_000;
/** How often the worker looks for copies of their data that Owners ask for and wait for (step 15). */
export const EXPORTS_EVERY_MS = 5_000;

/** Repeatable jobs (SP-08). */
export const SCHEDULES = [
  { queue: 'submit', name: JOB_NAMES.submitDue, every: 30_000 },
  /** Tracking checks are opened from the database every minute (step 08, decision S08-01). */
  { queue: 'submit', name: JOB_NAMES.checksDue, every: 60_000 },
  { queue: 'collect', name: JOB_NAMES.sweep, every: SWEEP_EVERY_MS },
  { queue: 'collect', name: JOB_NAMES.recover, every: RECOVER_EVERY_MS },
  { queue: 'extract', name: JOB_NAMES.extractBatchSubmit, every: 15 * 60_000 },
  { queue: 'extract', name: JOB_NAMES.extractBatchPoll, every: 10 * 60_000 },
  { queue: 'extract', name: JOB_NAMES.extractRecompute, every: 60_000 },
  { queue: 'metrics', name: JOB_NAMES.metricsDue, every: 60_000 },
  /** The 1st of every month at 03:00 UTC (decision S06-15). */
  { queue: 'metrics', name: JOB_NAMES.noiseEstimate, pattern: '0 3 1 * *' },
  /** What the answers cite, once a project's metrics are in, and the fixes being watched (step 12). */
  { queue: 'metrics', name: JOB_NAMES.sourcesDue, every: 60_000 },
  /** Guided setup waits on these checks, so they are looked for every 2 seconds (step 07). */
  { queue: 'fetch', name: JOB_NAMES.setupDue, every: SETUP_EVERY_MS },
  /** A member waits on the card for these, so they are looked for every 5 seconds (step 09). */
  { queue: 'fetch', name: JOB_NAMES.screenshotsDue, every: SCREENSHOTS_EVERY_MS },
  /** Cited pages, client sites and briefs: a person may be waiting for one (step 12). */
  { queue: 'fetch', name: JOB_NAMES.sourceWorkDue, every: SOURCE_WORK_EVERY_MS },
  /** Every running audit's next step: prepare, submit, Live, close, score, publish (step 10). */
  { queue: 'report', name: JOB_NAMES.auditsDue, every: AUDITS_EVERY_MS },
  /** Client reports and their emails (step 13). */
  { queue: 'report', name: JOB_NAMES.reportsDue, every: REPORTS_EVERY_MS },
  { queue: 'alert', name: JOB_NAMES.monitor, every: MONITOR_EVERY_SECONDS * 1000 },
  /** The alert rules over each check that is whole, and their messages (step 14). */
  { queue: 'alert', name: JOB_NAMES.alertsDue, every: ALERTS_EVERY_MS },
  /** Payment pages, and the mandates to stop (step 15). */
  { queue: 'billing-sync', name: JOB_NAMES.billingDue, every: BILLING_EVERY_MS },
  /** Periods that begin, renewals to ask for and those that were not paid (step 15). */
  { queue: 'billing-sync', name: JOB_NAMES.billingClock, every: 60_000 },
  /** The invoices of what was paid, and their PDFs (step 15). */
  { queue: 'billing-sync', name: JOB_NAMES.billingPapers, every: PAPERS_EVERY_MS },
  /** The emails about plans: renewals to pay, those that were not paid, data to be deleted (step 15). */
  { queue: 'billing-sync', name: JOB_NAMES.billingNotices, every: 60_000 },
  /** Workspaces whose Owner asked for it, or whose plan stopped 30 days ago, are deleted (step 15). */
  { queue: 'billing-sync', name: JOB_NAMES.billingClosing, every: CLOSING_EVERY_MS },
  /** The copies of their data that Owners ask for (step 15). */
  { queue: 'billing-sync', name: JOB_NAMES.billingExports, every: EXPORTS_EVERY_MS },
  /** 03:00 in India, where our books are kept (step 15, decision S15-02). */
  { queue: 'billing-sync', name: JOB_NAMES.billingReconcile, pattern: '30 21 * * *' },
  /** Half an hour later, when the last fees are in: the books of the month that ended (step 15). */
  { queue: 'billing-sync', name: JOB_NAMES.billingBooks, pattern: '0 22 * * *' },
] as const satisfies ReadonlyArray<{ queue: QueueName; name: string } & ScheduleTiming>;

const SCHEDULED: ReadonlySet<string> = new Set(SCHEDULES.map((schedule) => schedule.name));

/** A pingback whose task DataForSEO still has queued is looked at again a minute later, 10 times at most. */
const PINGBACK_WAIT_MS = 60_000;
const PINGBACK_MAX_WAITS = 10;

export interface PipelineSetup {
  /** What the jobs use, except the queues, which the worker supplies. */
  readonly context: Omit<PipelineContext, 'enqueue'>;
  /** The page fetcher's job (section 4.10). */
  readonly fetchPage?: (data: unknown) => Promise<unknown>;
  /** Guided setup's domain and rival checks (step 07 section 4.2). */
  readonly setupDue?: () => Promise<unknown>;
  /** Screenshots on request from the evidence card (step 09 section 4.3). */
  readonly screenshotsDue?: () => Promise<unknown>;
  /** What the answers cite, and the fixes being watched (step 12 sections 4.1 and 4.7). */
  readonly sourcesDue?: () => Promise<unknown>;
  /** The cited pages, client sites and briefs asked for (step 12 sections 4.2, 4.4 and 4.6). */
  readonly sourceWorkDue?: () => Promise<unknown>;
  /** The instant audits with something due (step 10 section 4.1). */
  readonly auditsDue?: (ctx: PipelineContext) => Promise<unknown>;
  /** The client reports, and their emails, with something due (step 13). */
  readonly reportsDue?: () => Promise<unknown>;
  /** What became of one email: a report's (step 13; F6-11, F6-14), or one about a plan (step 15). */
  readonly emailEvent?: (event: EmailEvent) => Promise<unknown>;
  /** The checks to judge, and the alerts to send (step 14). */
  readonly alertsDue?: () => Promise<unknown>;
  /** A Slack that took our access back (step 14; F7-06). */
  readonly slackEvent?: (event: SlackLost) => Promise<unknown>;
  /** The payment pages to open and to follow, and the mandates to stop (step 15). */
  readonly billingDue?: () => Promise<unknown>;
  /** What time does to the plans that are paid for (step 15). */
  readonly billingClock?: () => Promise<unknown>;
  /** The invoices of what was paid, and their PDFs (step 15; F8-15). */
  readonly billingPapers?: () => Promise<unknown>;
  /** The emails about plans, to their Owners (step 15; F8-11 to F8-14). */
  readonly billingNotices?: () => Promise<unknown>;
  /** The workspaces to delete, and the answers that only they had (step 15; F8-14, SP-33). */
  readonly billingClosing?: () => Promise<unknown>;
  /** The copies of their data that Owners ask for (step 15; F8-13, SP-33). */
  readonly billingExports?: () => Promise<unknown>;
  /** Our ledger beside Razorpay's (step 15). */
  readonly billingReconcile?: () => Promise<unknown>;
  /** The books of a month that is over, for our accountant (step 15; F8-15). */
  readonly billingBooks?: () => Promise<unknown>;
  /** Something changed at Razorpay (step 15; F8-18). */
  readonly paymentEvent?: (event: PaymentEvent) => Promise<unknown>;
  /** The extraction models (step 05); without them, extraction stores the alias stage alone. */
  readonly models?: ExtractionModels;
  /** Sends a job's error to Sentry (errors only, S01-12). */
  readonly report: (error: unknown, where: { readonly queue: string; readonly job: string }) => void;
  /** Registers the repeatable schedules; tests run the jobs themselves. */
  readonly schedules?: boolean;
}

export interface StartOptions {
  readonly redisUrl: string;
  /** Queue key prefix; tests pass their own so they never touch real queues. */
  readonly prefix?: string;
  /** How long to wait for Redis at start-up before giving up. */
  readonly connectTimeoutMs?: number;
  readonly log?: Pick<Console, 'info' | 'error'>;
  /** The collection pipeline's processors; without it the worker only declares the queues. */
  readonly pipeline?: PipelineSetup;
}

export interface StartedWorker {
  readonly queues: ReadonlyMap<QueueName, Queue>;
  readonly workers: ReadonlyMap<QueueName, Worker>;
  stop(): Promise<void>;
}

/**
 * Connects to Redis, declares every queue (SP-07) and, with a pipeline, starts the processors of
 * steps 04 to 15 and their schedules. Throws when Redis cannot be reached, so the platform restarts
 * the service instead of leaving it half-started.
 */
export async function startWorker(options: StartOptions): Promise<StartedWorker> {
  const { redisUrl, prefix = QUEUE_PREFIX, connectTimeoutMs = 10_000, log = console } = options;

  // BullMQ needs maxRetriesPerRequest: null for the blocking commands its workers use.
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    lazyConnect: true,
    connectTimeout: connectTimeoutMs,
  });
  // Without a listener ioredis prints every reconnect error twice; the message never holds the URL.
  connection.on('error', (error: Error) => log.error(`redis: ${error.message}`));

  try {
    await connection.connect();
    await connection.ping();
  } catch (error) {
    connection.disconnect();
    throw new Error('worker cannot reach Redis at start-up', { cause: error });
  }

  const queues = new Map(QUEUES.map((name) => [name, new Queue(name, { connection, prefix })] as const));
  const workers = new Map<QueueName, Worker>();

  if (options.pipeline) {
    const setup = options.pipeline;
    const ctx: PipelineContext = { ...setup.context, enqueue: enqueueOn(queues) };
    const ops = queueOps(queues);
    const processors: Partial<Record<QueueName, (job: Job, token?: string) => Promise<unknown>>> = {
      submit: (job) => {
        if (job.name === JOB_NAMES.submitDue) return submitDue(ctx);
        if (job.name === JOB_NAMES.checksDue) return checksDue(ctx);
        return unknownJob(job);
      },
      collect: (job, token) => collectProcessor(ctx, job, token),
      extract: (job) =>
        extractProcessor({ db: ctx.db, models: setup.models ?? NO_MODELS, now: ctx.now, log: ctx.log }, job),
      metrics: (job) => {
        if (job.name === JOB_NAMES.sourcesDue && setup.sourcesDue) return setup.sourcesDue();
        return metricsProcessor({ db: ctx.db, now: ctx.now, log: ctx.log }, job);
      },
      alert: (job) => {
        if (job.name === JOB_NAMES.monitor) return monitor(ctx, ops);
        if (job.name === JOB_NAMES.alertsDue && setup.alertsDue) return setup.alertsDue();
        if (job.name === JOB_NAMES.slackEvent && setup.slackEvent)
          return setup.slackEvent(job.data as SlackLost);
        return unknownJob(job);
      },
    };
    const { paymentEvent } = setup;
    const billing: Readonly<Record<string, (() => Promise<unknown>) | undefined>> = {
      [JOB_NAMES.billingDue]: setup.billingDue,
      [JOB_NAMES.billingClock]: setup.billingClock,
      [JOB_NAMES.billingPapers]: setup.billingPapers,
      [JOB_NAMES.billingNotices]: setup.billingNotices,
      [JOB_NAMES.billingClosing]: setup.billingClosing,
      [JOB_NAMES.billingExports]: setup.billingExports,
      [JOB_NAMES.billingReconcile]: setup.billingReconcile,
      [JOB_NAMES.billingBooks]: setup.billingBooks,
    };
    if (paymentEvent || Object.values(billing).some(Boolean)) {
      processors['billing-sync'] = (job) => {
        if (job.name === JOB_NAMES.paymentEvent && paymentEvent)
          return paymentEvent(job.data as PaymentEvent);
        return billing[job.name]?.() ?? unknownJob(job);
      };
    }
    if (setup.fetchPage || setup.setupDue || setup.screenshotsDue || setup.sourceWorkDue) {
      const { fetchPage, setupDue, screenshotsDue, sourceWorkDue } = setup;
      processors.fetch = (job) => {
        if (job.name === JOB_NAMES.fetchPage && fetchPage) return fetchPage(job.data);
        if (job.name === JOB_NAMES.setupDue && setupDue) return setupDue();
        if (job.name === JOB_NAMES.screenshotsDue && screenshotsDue) return screenshotsDue();
        if (job.name === JOB_NAMES.sourceWorkDue && sourceWorkDue) return sourceWorkDue();
        return unknownJob(job);
      };
    }
    if (setup.auditsDue || setup.reportsDue || setup.emailEvent) {
      const { auditsDue, reportsDue, emailEvent } = setup;
      processors.report = (job) => {
        if (job.name === JOB_NAMES.auditsDue && auditsDue) return auditsDue(ctx);
        if (job.name === JOB_NAMES.reportsDue && reportsDue) return reportsDue();
        if (job.name === JOB_NAMES.emailEvent && emailEvent) return emailEvent(job.data as EmailEvent);
        return unknownJob(job);
      };
    }
    const reporter = throttledReporter(setup.report);
    for (const [name, processor] of Object.entries(processors) as [
      QueueName,
      NonNullable<(typeof processors)[QueueName]>,
    ][]) {
      const worker = new Worker(name, processor, {
        connection,
        prefix,
        concurrency: CONCURRENCY[name],
      });
      worker.on('failed', (job, error) => {
        if (!job) return;
        void onFailed(ctx, name, job, error, reporter).catch((cause: unknown) =>
          log.error(
            `worker: a failed ${name} job was not recorded (${cause instanceof Error ? cause.message : 'error'})`,
          ),
        );
      });
      worker.on('error', (error) => log.error(`worker ${name}: ${error.message}`));
      workers.set(name, worker);
    }
    if (setup.schedules !== false) await registerSchedules(queues);
  }

  log.info(
    `worker ready: ${queues.size} queues (${QUEUES.join(', ')}); processing ${[...workers.keys()].join(', ') || 'none'}`,
  );

  return {
    queues,
    workers,
    async stop() {
      await Promise.all([...workers.values()].map((worker) => worker.close()));
      await Promise.all([...queues.values()].map((queue) => queue.close()));
      await connection.quit();
    },
  };
}

async function collectProcessor(ctx: PipelineContext, job: Job, token?: string): Promise<unknown> {
  switch (job.name) {
    case JOB_NAMES.sweep:
      return sweep(ctx);
    case JOB_NAMES.recover:
      return recoverFailedPingbacks(ctx);
    case JOB_NAMES.pingback:
    case JOB_NAMES.sweepTask:
    case JOB_NAMES.recoverTask: {
      const data = job.data as CollectJobData & { readonly waits?: number };
      const outcome = await collectTask(ctx, data);
      // Sweeps come back on their own; a pingback whose task is still queued is looked at again.
      if (outcome.outcome === 'waiting' && job.name === JOB_NAMES.pingback) {
        const waits = (data.waits ?? 0) + 1;
        if (waits <= PINGBACK_MAX_WAITS) {
          await job.updateData({ ...data, waits });
          await job.moveToDelayed(Date.now() + PINGBACK_WAIT_MS, token);
          throw new DelayedError();
        }
      }
      return outcome;
    }
    default:
      return unknownJob(job);
  }
}

async function extractProcessor(deps: ExtractDeps, job: Job): Promise<unknown> {
  switch (job.name) {
    case JOB_NAMES.extract:
      return extractAnswer(deps, job.data as ExtractJobData, {
        lastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
      });
    case JOB_NAMES.extractBatchSubmit:
      return submitBatch(deps);
    case JOB_NAMES.extractBatchPoll:
      return pollBatches(deps);
    case JOB_NAMES.extractRecompute:
      return recompute(deps);
    default:
      return unknownJob(job);
  }
}

async function metricsProcessor(deps: MetricsDeps, job: Job): Promise<unknown> {
  switch (job.name) {
    case JOB_NAMES.metricsDue:
      return computeDue(deps);
    case JOB_NAMES.noiseEstimate:
      return estimateNoise(deps);
    default:
      return unknownJob(job);
  }
}

function unknownJob(job: Job): never {
  throw new UnrecoverableError(`no processor for ${job.queueName} job "${job.name}"`);
}

/**
 * A job failed. A one-off job that has used every attempt is mirrored to `dead_letters` for
 * /admin (SP-08); scheduled jobs simply run again at their next time. Sentry hears of both.
 */
async function onFailed(
  ctx: PipelineContext,
  queue: QueueName,
  job: Job,
  error: Error,
  report: (error: unknown, where: { queue: string; job: string }) => void,
): Promise<void> {
  const final = job.attemptsMade >= (job.opts.attempts ?? 1) || error instanceof UnrecoverableError;
  if (SCHEDULED.has(job.name)) {
    report(error, { queue, job: job.name });
    return;
  }
  if (!final) return;
  report(error, { queue, job: job.name });
  await recordDeadLetter(
    ctx.db,
    {
      queue,
      jobId: job.id ?? '',
      jobName: job.name,
      data: job.data,
      error: error.message,
      attempts: job.attemptsMade,
    },
    ctx.now(),
  );
}

/** The same error from the same job is reported at most once an hour, so a refused login cannot flood Sentry. */
function throttledReporter(
  report: PipelineSetup['report'],
): (error: unknown, where: { queue: string; job: string }) => void {
  const last = new Map<string, number>();
  return (error, where) => {
    const key = `${where.queue}|${where.job}|${error instanceof Error ? error.message : String(error)}`;
    const now = Date.now();
    if ((last.get(key) ?? 0) > now - 3_600_000) return;
    last.set(key, now);
    report(error, where);
  };
}

function enqueueOn(queues: ReadonlyMap<QueueName, Queue>): Enqueue {
  const add = async (name: QueueName, jobs: readonly NewJob<unknown>[]) => {
    if (jobs.length === 0) return;
    const queue = queues.get(name);
    if (!queue) throw new Error(`no ${name} queue`);
    // A job id already in the queue is not added again (SP-08).
    await queue.addBulk(
      jobs.map((job) => ({
        name: job.name,
        data: job.data,
        opts: { jobId: job.jobId, ...JOB_RETRIES, ...JOB_RETENTION },
      })),
    );
  };
  return {
    submit: (jobs) => add('submit', jobs),
    collect: (jobs) => add('collect', jobs),
    extract: (jobs) => add('extract', jobs),
  };
}

/** Upserts each schedule: restarting the worker never adds a second one. */
export async function registerSchedules(queues: ReadonlyMap<QueueName, Queue>): Promise<void> {
  for (const schedule of SCHEDULES) {
    await queues
      .get(schedule.queue)
      ?.upsertJobScheduler(
        schedule.name,
        'pattern' in schedule ? { pattern: schedule.pattern, tz: 'UTC' } : { every: schedule.every },
        {
          name: schedule.name,
          opts: { attempts: 1, removeOnComplete: { count: 100 }, removeOnFail: { count: 100 } },
        },
      );
  }
}

function queueOps(queues: ReadonlyMap<QueueName, Queue>): QueueOps {
  const job = async (queue: string, jobId: string) => queues.get(queue as QueueName)?.getJob(jobId);
  return {
    async stats() {
      const now = Date.now();
      const out: Record<string, QueueSnapshot> = {};
      for (const [name, queue] of queues) {
        const counts = await queue.getJobCounts('waiting', 'prioritized', 'active', 'delayed', 'failed');
        const oldest = await queue.getJobs(['waiting', 'prioritized'], 0, 0, true);
        // Waiting since it was added, its delay ran out, or its last attempt started.
        const since = oldest.map((j) => Math.max(j.timestamp + (j.delay || 0), j.processedOn ?? 0));
        const first = since.length > 0 ? Math.min(...since) : null;
        out[name] = {
          waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
          active: counts.active ?? 0,
          delayed: counts.delayed ?? 0,
          failed: counts.failed ?? 0,
          oldest_waiting_seconds: first === null ? null : Math.max(0, Math.round((now - first) / 1000)),
          processed: (PROCESSED_QUEUES as readonly string[]).includes(name),
        };
      }
      return out;
    },
    async retry(queue, jobId) {
      const found = await job(queue, jobId);
      if (!found) return false;
      if (await found.isFailed())
        await found.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
      return true;
    },
    async discard(queue, jobId) {
      const found = await job(queue, jobId);
      if (!found) return false;
      await found.remove();
      return true;
    },
  };
}
