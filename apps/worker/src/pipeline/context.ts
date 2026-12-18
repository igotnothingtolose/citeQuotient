import type { DataForSeoClient, RawStore } from '@cq/adapters';
import { JOB_NAMES } from '@cq/core';
import type { AlertKind, Db } from '@cq/db/pipeline';

/** A `collect` job: fetch one DataForSEO task (section 4.4). */
export interface CollectJobData {
  /** DataForSEO's task id. */
  readonly taskId: string;
  /** The tag DataForSEO sent back with a pingback; sweeps and error-log recoveries have none. */
  readonly tag?: string | null;
  /** When the pingback arrived (UTC); pingback jobs only. */
  readonly receivedAt?: string;
}

/** An `extract` job: one answer for one linked project (step 05). */
export interface ExtractJobData {
  readonly answerId: string;
  readonly projectId: string;
  readonly workspaceId: string;
}

/** The extraction of one answer, queued once per project that links it, however often it is linked. */
export function extractionJobs(
  answerId: string,
  links: readonly { readonly projectId: string; readonly workspaceId: string }[],
): NewJob<ExtractJobData>[] {
  const projects = new Map(links.map((link) => [link.projectId, link.workspaceId] as const));
  return [...projects].map(([projectId, workspaceId]) => ({
    name: JOB_NAMES.extract,
    jobId: `extract-${answerId}-${projectId}`,
    data: { answerId, projectId, workspaceId },
  }));
}

/** A job to add, with the id that keeps it from being added twice (SP-08). */
export interface NewJob<T> {
  readonly name: string;
  readonly jobId: string;
  readonly data: T;
}

export interface Enqueue {
  /** A submit run ahead of its schedule: an audit's questions are posted at once (step 10). */
  submit(jobs: readonly NewJob<Readonly<Record<string, never>>>[]): Promise<void>;
  collect(jobs: readonly NewJob<CollectJobData>[]): Promise<void>;
  extract(jobs: readonly NewJob<ExtractJobData>[]): Promise<void>;
}

/** An alert raised for the first time, sent to the founders once (SP-31). Never to customers. */
export interface RaisedAlert {
  /** The `ops_alerts` row: each alert opened is its own Sentry issue, so each one is emailed. */
  readonly id: string;
  readonly kind: AlertKind;
  readonly subject: string;
  readonly message: string;
}

export interface PipelineSettings {
  /** Daily spend at which the founders are alerted, in micros (DAILY_SPEND_BUDGET_USD, default $5). */
  readonly dailyBudgetMicros: number;
  /** DataForSEO balance below which the founders are alerted, in micros (BALANCE_ALERT_USD, default $10). */
  readonly balanceAlertMicros: number;
}

/** Everything the pipeline jobs use, so tests can pass fakes for DataForSEO, R2 and the queues. */
export interface PipelineContext {
  /** The service connection (workers only, SP-05). */
  readonly db: Db;
  /**
   * Null without DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD (local development and CI): nothing is
   * posted or fetched, and tasks wait.
   */
  readonly dataforseo: DataForSeoClient | null;
  /** Where raw responses go first (SP-12). */
  readonly raw: RawStore;
  /**
   * `<PINGBACK_URL>/dataforseo/pingback?token=…&id=$id&tag=$tag`; null without PINGBACK_URL and
   * PINGBACK_SECRET, when nothing is posted.
   */
  readonly pingbackUrl: string | null;
  /** Values replaced by REDACTED in every raw copy and log line: the pingback secret. */
  readonly secrets: readonly string[];
  readonly enqueue: Enqueue;
  readonly notify: (alert: RaisedAlert) => void;
  readonly settings: PipelineSettings;
  readonly now: () => Date;
  readonly log: Pick<Console, 'info' | 'warn' | 'error'>;
}

/** The pingback URL DataForSEO calls when a task finishes; it fills in `$id` and `$tag`. */
export function pingbackUrlFor(base: string, secret: string): string {
  const url = new URL(base);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !local) {
    throw new Error('PINGBACK_URL must be an https:// address: the token travels in the URL.');
  }
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path}/dataforseo/pingback?token=${encodeURIComponent(secret)}&id=$id&tag=$tag`;
}

/** Replaces each secret (and its URL-encoded form) with REDACTED. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length < 8) continue;
    out = out.replaceAll(secret, 'REDACTED').replaceAll(encodeURIComponent(secret), 'REDACTED');
  }
  return out;
}
