import { ENGINES, SUBMISSIONS_PAUSED_FLAG, type Engine, type EngineOutcomes } from '@cq/core';
import { iso, type Db } from './db';

/** The switch that stops every submission after 40200, 40210 or 40207 (section 4.5). */
export const PAUSE_FLAG = SUBMISSIONS_PAUSED_FLAG;
/** How far the error-log recovery has read DataForSEO's failed pingbacks. */
export const ERROR_LOG_FLAG = 'error_log_read_until';

export type AlertKind =
  | 'balance_low'
  | 'payment_required'
  | 'ip_not_allowed'
  | 'failure_rate'
  | 'queue_delay'
  | 'daily_spend'
  | 'low_coverage'
  | 'billing';

export async function readFlag<T>(db: Db, key: string): Promise<T | null> {
  const [row] = await db<{ value: T }[]>`select value from public.ops_flags where key = ${key}`;
  return row ? row.value : null;
}

export async function writeFlag(
  db: Db,
  key: string,
  value: Record<string, unknown>,
  now: Date,
): Promise<void> {
  await db`
    insert into public.ops_flags (key, value, updated_at)
    values (${key}, ${db.json(value as Parameters<Db['json']>[0])}, ${iso(now)})
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`;
}

export async function submissionsPaused(db: Db): Promise<boolean> {
  return (await readFlag(db, PAUSE_FLAG)) !== null;
}

/** Stops every submission until a founder resumes them from /admin (`resume_submissions`). */
export async function pauseSubmissions(
  db: Db,
  reason: { readonly code: number; readonly message: string },
  now: Date,
): Promise<void> {
  await db`
    insert into public.ops_flags (key, value, updated_at)
    values (${PAUSE_FLAG}, ${db.json({ code: reason.code, message: reason.message, since: iso(now) })}, ${iso(now)})
    on conflict (key) do nothing`;
}

export interface AlertInput {
  readonly kind: AlertKind;
  /** The engine or queue the alert is about; empty for account-wide alerts. */
  readonly subject?: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

/**
 * Raises an alert to the founders (SP-31), or notes that an open one is still true. `isNew` says
 * whether it was just raised, so it is sent once rather than every few minutes.
 */
export async function raiseAlert(
  db: Db,
  alert: AlertInput,
  now: Date,
): Promise<{ id: string; isNew: boolean }> {
  const details = db.json((alert.details ?? {}) as Parameters<Db['json']>[0]);
  const [row] = await db<{ id: string; is_new: boolean }[]>`
    insert into public.ops_alerts (kind, subject, message, details, raised_at, last_seen_at)
    values (${alert.kind}, ${alert.subject ?? ''}, ${alert.message}, ${details}, ${iso(now)}, ${iso(now)})
    on conflict (kind, subject) where resolved_at is null
    do update set message = excluded.message, details = excluded.details, last_seen_at = excluded.last_seen_at,
                  times_seen = public.ops_alerts.times_seen + 1
    returning id, (xmax = 0) as is_new`;
  if (!row) throw new Error('the alert was not recorded');
  return { id: row.id, isNew: row.is_new };
}

/** Resolves the open alerts of one kind whose subject is no longer firing. */
export async function resolveAlertsExcept(
  db: Db,
  kind: AlertKind,
  firing: readonly string[],
  now: Date,
): Promise<number> {
  const resolved =
    firing.length === 0
      ? await db`
          update public.ops_alerts set resolved_at = ${iso(now)}
          where kind = ${kind} and resolved_at is null`
      : await db`
          update public.ops_alerts set resolved_at = ${iso(now)}
          where kind = ${kind} and resolved_at is null and subject <> all(${db.array([...firing])}::text[])`;
  return resolved.count;
}

export interface QueueSnapshot {
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly failed: number;
  /** Age of the oldest waiting job in seconds; null when none waits. */
  readonly oldest_waiting_seconds: number | null;
  /** Whether a step-04 processor works this queue yet (extraction arrives in step 05). */
  readonly processed: boolean;
}

export interface Snapshot {
  readonly takenAt: Date;
  readonly queues: Readonly<Record<string, QueueSnapshot>>;
  readonly balanceMicros: number | null;
  readonly dailySpendMicros: number;
  readonly dailyBudgetMicros: number | null;
  readonly failureRates: Readonly<Record<string, EngineOutcomes & { readonly rate: number | null }>>;
  readonly deadLetters: number;
}

/** What the workers saw, for /admin, which cannot reach Redis itself (decision S04-08). */
export async function insertSnapshot(db: Db, snapshot: Snapshot): Promise<void> {
  await db`
    insert into public.ops_snapshots (taken_at, queues, balance_micros, daily_spend_micros, daily_budget_micros,
                                      failure_rates, dead_letters)
    values (${iso(snapshot.takenAt)}, ${db.json(snapshot.queues as unknown as Parameters<Db['json']>[0])},
            ${snapshot.balanceMicros}, ${snapshot.dailySpendMicros}, ${snapshot.dailyBudgetMicros},
            ${db.json(snapshot.failureRates as unknown as Parameters<Db['json']>[0])}, ${snapshot.deadLetters})`;
  // A week of 5-minute snapshots is plenty for the admin view.
  await db`delete from public.ops_snapshots where taken_at < ${iso(new Date(snapshot.takenAt.getTime() - 7 * 86_400_000))}`;
}

export interface DeadLetterInput {
  readonly queue: string;
  readonly jobId: string;
  readonly jobName: string;
  readonly data: unknown;
  readonly error: string;
  readonly attempts: number;
}

/** Mirrors a job that failed for good into `dead_letters` (SP-08); a job is listed once while open. */
export async function recordDeadLetter(db: Db, letter: DeadLetterInput, now: Date): Promise<void> {
  await db`
    insert into public.dead_letters (queue, job_id, job_name, data, error, attempts, failed_at)
    values (${letter.queue}, ${letter.jobId}, ${letter.jobName},
            ${db.json((letter.data ?? {}) as Parameters<Db['json']>[0])}, ${letter.error.slice(0, 2000)},
            ${letter.attempts}, ${iso(now)})
    on conflict (queue, job_id) where state in ('dead', 'retry_requested', 'discard_requested') do nothing`;
}

export interface DeadLetterRequest {
  readonly id: string;
  readonly queue: string;
  readonly job_id: string;
  readonly job_name: string;
  readonly data: unknown;
  readonly state: 'retry_requested' | 'discard_requested';
}

/** The founders' retry and discard requests from /admin, for the worker to carry out. */
export async function deadLetterRequests(db: Db): Promise<DeadLetterRequest[]> {
  const rows = await db<DeadLetterRequest[]>`
    select id, queue, job_id, job_name, data, state from public.dead_letters
    where state in ('retry_requested', 'discard_requested')
    order by requested_at
    limit 100`;
  return [...rows];
}

export async function settleDeadLetter(
  db: Db,
  id: string,
  state: 'retried' | 'discarded',
  now: Date,
): Promise<void> {
  await db`update public.dead_letters set state = ${state}, resolved_at = ${iso(now)} where id = ${id}`;
}

export async function openDeadLetters(db: Db): Promise<number> {
  const [row] = await db<{ count: number }[]>`
    select count(*)::int as count from public.dead_letters where state <> 'retried' and state <> 'discarded'`;
  return row?.count ?? 0;
}

/**
 * What the pipeline spent since a time, in micros (section 4.8): DataForSEO tasks as posted, page fetches
 * through Content Parsing, screenshots, LLM calls, and what an audit had cost that was deleted since.
 */
export async function spendSince(db: Db, since: Date): Promise<number> {
  const [row] = await db<{ micros: string }[]>`
    select (
      coalesce((select sum(cost_micros) from public.tasks where posted_at >= ${iso(since)}), 0)
      + coalesce((select sum(cost_micros) from public.page_fetches where fetched_at >= ${iso(since)}), 0)
      + coalesce((select sum(cost_micros) from public.usage_events
                  where kind in ('llm_call', 'screenshot', 'audit') and occurred_at >= ${iso(since)}), 0)
    )::text as micros`;
  return Number(row?.micros ?? 0);
}

/**
 * Tasks of each engine that ended since a time, and how many failed: ended without an answer, or
 * answered with status "error". A task replaced by its 40101 retry is left out; its retry counts.
 */
export async function engineOutcomesSince(db: Db, since: Date): Promise<Record<Engine, EngineOutcomes>> {
  const rows = await db<{ engine: Engine; finished: number; failed: number }[]>`
    select t.engine,
           count(*)::int as finished,
           count(*) filter (where t.state = 'failed' or a.status = 'error')::int as failed
    from public.tasks t
    left join public.answers a on a.task_id = t.id
    where t.state in ('collected', 'failed')
      and coalesce(t.fetched_at, t.posted_at, t.claimed_at, t.created_at) >= ${iso(since)}
      and not exists (select 1 from public.tasks r where r.retry_of = t.id)
    group by t.engine`;
  const outcomes = Object.fromEntries(
    ENGINES.map((engine) => [engine, { finished: 0, failed: 0 }]),
  ) as Record<Engine, EngineOutcomes>;
  for (const row of rows) outcomes[row.engine] = { finished: row.finished, failed: row.failed };
  return outcomes;
}
