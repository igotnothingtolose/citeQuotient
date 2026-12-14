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
  metrics: 'Compute and store metrics for a finished check',
  fetch: 'Fetch cited and client pages',
  report: 'Freeze snapshots and render report PDFs',
  alert: 'Run the alert rules after a check',
  'billing-sync': 'Sync subscriptions and usage with the payment providers',
};
