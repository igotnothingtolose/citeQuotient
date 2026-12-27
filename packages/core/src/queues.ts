/**
 * Worker queues (SP-08). Slow or external work runs in workers behind these queues (SP-07).
 * Step 01 fixes the names; step 04 builds the processors, concurrency limits and dead-letter view.
 */
export const QUEUES = [
  'submit',
  'collect',
  'extract',
  'metrics',
  'fetch',
  'report',
  'alert',
  'billing-sync',
] as const;

export type QueueName = (typeof QUEUES)[number];

/**
 * Prefix of every queue key in Redis, so our keys stand apart in a shared Redis. Every service
 * that touches a queue uses it: the worker declares the queues, the pingback service adds
 * `collect` jobs (step 02).
 */
export const QUEUE_PREFIX = 'cq';

export const QUEUE_PURPOSE: Readonly<Record<QueueName, string>> = {
  submit: 'Post tasks to DataForSEO, up to 100 a call',
  collect: 'Fetch finished tasks after a pingback or a sweep',
  extract: 'Match aliases and run the LLM pass on each answer',
  metrics: 'Compute and store metrics for a finished check, and count what its answers cite',
  fetch: 'Fetch cited and client pages, and write the briefs of fixes',
  report: 'Run instant audits, make client reports, print their PDFs and email them',
  alert: 'Run the alert rules after a check and send what they find; the founders’ figures',
  'billing-sync':
    'Open payment pages, keep plans in step with what was paid at the provider, and write the invoices',
};

/**
 * The jobs on each queue (step 04 section 4.7). Repeatable jobs are registered by the worker; the
 * pingback service adds `pingback` jobs to `collect`, `emailEvent` jobs to `report`, `slackEvent` jobs to
 * `alert` and `paymentEvent` jobs to `billing-sync`.
 */
export const JOB_NAMES = {
  /** submit, every 30 seconds: post every due task, up to 100 a call. */
  submitDue: 'submit-due',
  /**
   * submit, every minute: open the tracking checks due in this hour (and catch up on the past
   * day's), each prompt in its weekly slot or at the daily hour, and request their runs (step 08).
   */
  checksDue: 'checks-due',
  /** collect: one finished task, after DataForSEO's pingback (added by the pingback service). */
  pingback: 'dataforseo-pingback',
  /** collect: one task the sweeper found without a pingback, or never collected. */
  sweepTask: 'dataforseo-sweep',
  /** collect: one task whose pingback failed, from DataForSEO's error log. */
  recoverTask: 'dataforseo-recover',
  /** collect, every 5 minutes: the sweeper. */
  sweep: 'sweep',
  /** collect, every 30 minutes: read DataForSEO's error log of failed pingbacks. */
  recover: 'recover-error-log',
  /** extract: one answer for one linked project (step 05). */
  extract: 'extract-answer',
  /** extract, every 15 minutes: send the answers waiting for the LLM in one provider batch (SP-23). */
  extractBatchSubmit: 'extract-batch-submit',
  /** extract, every 10 minutes: read finished batches and apply their results. */
  extractBatchPoll: 'extract-batch-poll',
  /** extract, every minute: recompute the past extractions of projects whose lists changed (F3-14). */
  extractRecompute: 'extract-recompute',
  /**
   * metrics, every minute: compute the project weeks whose requests have been quiet for a moment
   * (a check closed, or an extraction of a closed check changed) and store their values (step 06).
   */
  metricsDue: 'metrics-due',
  /** metrics, monthly: re-estimate the noise parameters from the tracked weekly checks (F7-10). */
  noiseEstimate: 'noise-estimate',
  /**
   * metrics, every minute: count what the answers cite for projects with new metrics, ask for the pages
   * and the client sites due to be read, and measure the fixes being watched (step 12).
   */
  sourcesDue: 'sources-due',
  /** fetch: one page for the page fetcher. */
  fetchPage: 'fetch-page',
  /** fetch, every 2 seconds: guided setup's domain and rival checks, filed by the web app (step 07). */
  setupDue: 'setup-due',
  /** fetch, every 5 seconds: the screenshots members asked for on the evidence card (step 09). */
  screenshotsDue: 'screenshots-due',
  /** fetch, every 3 seconds: the cited pages, client sites and briefs asked for (step 12). */
  sourceWorkDue: 'source-work-due',
  /**
   * report, every 3 seconds: what each instant audit needs next, from drafting its questions to
   * publishing its report (step 10).
   */
  auditsDue: 'audits-due',
  /** report, every 15 seconds: what client reports and their emails need next (step 13). */
  reportsDue: 'reports-due',
  /** report: what became of one report's email, from Resend (added by the pingback service, step 13). */
  emailEvent: 'email-event',
  /** alert, every 5 minutes: queue, balance, spend and failure figures, and the founders' alerts. */
  monitor: 'monitor',
  /** alert, every 30 seconds: run the rules over the checks that are whole, and send what is due (step 14). */
  alertsDue: 'alerts-due',
  /** alert: a workspace's Slack took our token back, from Slack (added by the pingback service, step 14). */
  slackEvent: 'slack-event',
  /**
   * billing-sync, every 3 seconds: open the payment pages that were asked for, look what became of the open
   * ones, and stop the mandates that were replaced (step 15).
   */
  billingDue: 'billing-due',
  /**
   * billing-sync, every minute: what time does to the plans that are paid for, and the mandates whose charge
   * is due (step 15).
   */
  billingClock: 'billing-clock',
  /** billing-sync, every 5 seconds: write the invoices of what was paid, and print them (step 15). */
  billingPapers: 'billing-papers',
  /** billing-sync, every minute: the emails about plans, to their Owners (step 15). */
  billingNotices: 'billing-notices',
  /**
   * billing-sync, every 5 minutes: delete the workspaces whose day has come, and the answers that only they
   * had (step 15).
   */
  billingClosing: 'billing-closing',
  /** billing-sync, every 5 seconds: the copies of their data that Owners ask for (step 15). */
  billingExports: 'billing-exports',
  /** billing-sync, every night: our ledger beside the payment provider's (step 15). */
  billingReconcile: 'billing-reconcile',
  /** billing-sync, every night: the books of a month that is over, for our accountant (step 15). */
  billingBooks: 'billing-books',
  /** billing-sync: something changed at the payment provider (added by the pingback service, step 15). */
  paymentEvent: 'payment-event',
} as const;

/**
 * Retries for one-off jobs (SP-08): 5 attempts, backing off exponentially from 30 seconds with
 * jitter. A job that fails every attempt stays in BullMQ's failed set and is listed in /admin's
 * dead letters, where a founder retries or discards it.
 */
export const JOB_RETRIES = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000, jitter: 0.5 },
} as const;

/**
 * How long finished jobs are kept, in seconds: completed ones a week (the step 02 timing test
 * lists pingbacks; a repeated pingback within the week is recognised), failed ones 30 days.
 */
export const JOB_RETENTION = {
  removeOnComplete: { age: 7 * 86_400 },
  removeOnFail: { age: 30 * 86_400 },
} as const;
