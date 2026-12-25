import {
  ENGINES,
  ENGINE_LABELS,
  FAILURE_RATE_MIN_FINISHED,
  MONITOR_EVERY_SECONDS,
  QUEUES,
  SUBMISSIONS_PAUSED_FLAG,
  failureRate,
  failureRateAlarming,
  queueDelayed,
  type Engine,
} from '@cq/core';
import type {
  AlertKind,
  DeadLetterRow,
  DeadLetterState,
  OpsAlertRow,
  OpsFlagRow,
  OpsSnapshotRow,
} from '../supabase/database';
import type { AppSupabase } from '../supabase/server';

/*
 * The founders' operations view, /admin (step 04 sections 4.7 and 4.8; SP-08, SP-31). The web app
 * cannot reach the workers' Redis, so it reads what the workers' monitor wrote: the latest
 * snapshot of the queues, the DataForSEO balance, the day's spend and the failure rate per engine,
 * with the alerts, the dead letters and the pause switch (decision S04-08). Row-level security
 * shows these rows to the people in `platform_admins` and to no one else, and the founders'
 * actions are database functions that check again. Every number comes from the metric layer.
 */

/** A snapshot older than three of the monitor's runs means the monitor itself has stopped. */
export const SNAPSHOT_STALE_SECONDS = 3 * MONITOR_EVERY_SECONDS;
/** Dead letters waiting for a decision that the page lists; more than this says "or more". */
export const DEAD_LETTERS_SHOWN = 200;
const SETTLED_SHOWN = 10;
const OPEN_ALERTS_SHOWN = 100;
const RESOLVED_ALERTS_SHOWN = 20;

export const ALERT_LABELS: Readonly<Record<AlertKind, string>> = {
  balance_low: 'Balance low',
  payment_required: 'Out of funds',
  ip_not_allowed: 'IP address refused',
  failure_rate: 'Failure rate',
  queue_delay: 'Queue delay',
  daily_spend: 'Daily spend',
  low_coverage: 'Low coverage',
  billing: 'Billing',
};

/** Alerts that only resuming submissions settles: resuming resolves them too. */
export const PAUSE_ALERTS: ReadonlySet<AlertKind> = new Set(['payment_required', 'ip_not_allowed']);

export const DEAD_LETTER_STATES: Readonly<Record<DeadLetterState, string>> = {
  dead: 'Waiting for a decision',
  retry_requested: 'Retry requested',
  discard_requested: 'Discard requested',
  retried: 'Retried',
  discarded: 'Discarded',
};

const WAITING: DeadLetterState[] = ['dead', 'retry_requested', 'discard_requested'];
const SETTLED: DeadLetterState[] = ['retried', 'discarded'];

export interface QueueHealth {
  readonly name: string;
  /** Null when the snapshot does not say: unknown, never 0. */
  readonly waiting: number | null;
  readonly active: number | null;
  readonly delayed: number | null;
  readonly failed: number | null;
  /** Age of the oldest waiting job; null when none waits or the snapshot does not say. */
  readonly oldestWaitingSeconds: number | null;
  /** False for queues whose worker arrives in a later step: they hold jobs but raise no delay alert. */
  readonly processed: boolean;
  /** The oldest job has waited past the alert threshold. */
  readonly slow: boolean;
}

export interface EngineHealth {
  readonly engine: Engine;
  readonly label: string;
  readonly finished: number;
  readonly failed: number;
  /** Null when no task ended in the window: "no tasks ended", never 0%. */
  readonly rate: number | null;
  /** Too few tasks ended for the rate to raise an alert. */
  readonly tooFew: boolean;
  readonly alarming: boolean;
}

export interface SnapshotHealth {
  readonly takenAt: string;
  readonly ageSeconds: number;
  /** The monitor has missed three runs: every number below may be out of date. */
  readonly stale: boolean;
  readonly queues: readonly QueueHealth[];
  /** Null when the monitor could not read it: no DataForSEO login, or no answer. */
  readonly balanceMicros: number | null;
  readonly dailySpendMicros: number;
  /** Null when no daily budget is set. */
  readonly dailyBudgetMicros: number | null;
  readonly engines: readonly EngineHealth[];
  readonly deadLetters: number;
}

export interface Pause {
  readonly since: string;
  /** DataForSEO's code: 40200 or 40210 (funds), 40207 (IP address). */
  readonly code: number | null;
  readonly message: string | null;
}

export type OpsAlert = Pick<
  OpsAlertRow,
  'id' | 'kind' | 'subject' | 'message' | 'raised_at' | 'last_seen_at' | 'times_seen' | 'resolved_at'
>;

export type DeadLetter = Omit<DeadLetterRow, 'requested_by'>;

export interface OpsView {
  /** Null until the workers' monitor has run once. */
  readonly snapshot: SnapshotHealth | null;
  /** Set while every submission is paused. */
  readonly pause: Pause | null;
  readonly openAlerts: readonly OpsAlert[];
  readonly resolvedAlerts: readonly OpsAlert[];
  /** Waiting for a decision, or for the monitor to apply one; newest first. */
  readonly deadLetters: readonly DeadLetter[];
  /** More dead letters wait than the page lists. */
  readonly moreDeadLetters: boolean;
  readonly settledDeadLetters: readonly DeadLetter[];
}

type SnapshotSource = Pick<
  OpsSnapshotRow,
  | 'taken_at'
  | 'queues'
  | 'balance_micros'
  | 'daily_spend_micros'
  | 'daily_budget_micros'
  | 'failure_rates'
  | 'dead_letters'
>;

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function queueHealth(name: string, stats: Record<string, unknown>): QueueHealth {
  const oldestWaitingSeconds = count(stats.oldest_waiting_seconds);
  const processed = stats.processed === true;
  return {
    name,
    waiting: count(stats.waiting),
    active: count(stats.active),
    delayed: count(stats.delayed),
    failed: count(stats.failed),
    oldestWaitingSeconds,
    processed,
    slow: processed && queueDelayed(oldestWaitingSeconds),
  };
}

function engineHealth(engine: Engine, stats: Record<string, unknown>): EngineHealth {
  const outcomes = { finished: count(stats.finished) ?? 0, failed: count(stats.failed) ?? 0 };
  return {
    engine,
    label: ENGINE_LABELS[engine],
    ...outcomes,
    rate: failureRate(outcomes),
    tooFew: outcomes.finished < FAILURE_RATE_MIN_FINISHED,
    alarming: failureRateAlarming(outcomes),
  };
}

/**
 * The latest snapshot, read as the worker wrote it: every queue the app knows, in its order, then
 * any other the worker reported; every engine. Rates come from the metric layer, not the stored
 * rate. Anything missing stays unknown.
 */
export function snapshotHealth(row: SnapshotSource, now: Date): SnapshotHealth {
  const queues = record(row.queues);
  const rates = record(row.failure_rates);
  const known = new Set<string>(QUEUES);
  const names = [
    ...QUEUES,
    ...Object.keys(queues)
      .filter((name) => !known.has(name))
      .sort(),
  ];
  const ageSeconds = Math.max(0, Math.round((now.getTime() - Date.parse(row.taken_at)) / 1000));
  return {
    takenAt: row.taken_at,
    ageSeconds,
    stale: ageSeconds > SNAPSHOT_STALE_SECONDS,
    queues: names.map((name) => queueHealth(name, record(queues[name]))),
    balanceMicros: count(row.balance_micros),
    dailySpendMicros: count(row.daily_spend_micros) ?? 0,
    dailyBudgetMicros: count(row.daily_budget_micros),
    engines: ENGINES.map((engine) => engineHealth(engine, record(rates[engine]))),
    deadLetters: count(row.dead_letters) ?? 0,
  };
}

/** The pause switch as the workers set it: `{code, message, since}`. */
export function pauseFrom(row: Pick<OpsFlagRow, 'value' | 'updated_at'> | null): Pause | null {
  if (!row) return null;
  const value = record(row.value);
  return {
    since: typeof value.since === 'string' ? value.since : row.updated_at,
    code: typeof value.code === 'number' && value.code > 0 ? value.code : null,
    message: typeof value.message === 'string' && value.message.trim() !== '' ? value.message : null,
  };
}

/** Dead letters per queue, from those the page lists. */
export function deadLettersByQueue(deadLetters: readonly DeadLetter[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const letter of deadLetters) counts.set(letter.queue, (counts.get(letter.queue) ?? 0) + 1);
  return counts;
}

/** "45s", "2m 05s", "3h 20m", "2d 4h"; a dash when there is nothing to time. */
export function formatAge(seconds: number | null): string {
  if (seconds === null) return '—';
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** A failure rate as a percentage with one decimal. */
export function formatRate(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

/** Whether this person is one of the founders listed in `platform_admins`. */
export async function isPlatformAdmin(supabase: AppSupabase, userId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('platform_admins')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`Founder access could not be checked (${error.code ?? 'error'})`);
  return data !== null;
}

/** Everything /admin shows, read with the founder's own session. */
export async function fetchOpsView(supabase: AppSupabase, now: Date): Promise<OpsView> {
  const deadLetterColumns =
    'id, queue, job_id, job_name, data, error, attempts, failed_at, state, requested_at, resolved_at';
  const alertColumns = 'id, kind, subject, message, raised_at, last_seen_at, times_seen, resolved_at';
  const [snapshot, flag, open, resolved, waiting, settled] = await Promise.all([
    supabase
      .from('ops_snapshots')
      .select(
        'taken_at, queues, balance_micros, daily_spend_micros, daily_budget_micros, failure_rates, dead_letters',
      )
      .order('taken_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.from('ops_flags').select('value, updated_at').eq('key', SUBMISSIONS_PAUSED_FLAG).maybeSingle(),
    supabase
      .from('ops_alerts')
      .select(alertColumns)
      .is('resolved_at', null)
      .order('raised_at', { ascending: false })
      .limit(OPEN_ALERTS_SHOWN),
    supabase
      .from('ops_alerts')
      .select(alertColumns)
      .not('resolved_at', 'is', null)
      .order('resolved_at', { ascending: false })
      .limit(RESOLVED_ALERTS_SHOWN),
    supabase
      .from('dead_letters')
      .select(deadLetterColumns)
      .in('state', WAITING)
      .order('failed_at', { ascending: false })
      .limit(DEAD_LETTERS_SHOWN + 1),
    supabase
      .from('dead_letters')
      .select(deadLetterColumns)
      .in('state', SETTLED)
      .order('resolved_at', { ascending: false })
      .limit(SETTLED_SHOWN),
  ]);
  const failed = [snapshot, flag, open, resolved, waiting, settled].find((reply) => reply.error);
  if (failed?.error) {
    throw new Error(`The operations view could not be read (${failed.error.code ?? 'error'})`);
  }
  const deadLetters = waiting.data ?? [];
  return {
    snapshot: snapshot.data ? snapshotHealth(snapshot.data, now) : null,
    pause: pauseFrom(flag.data),
    openAlerts: open.data ?? [],
    resolvedAlerts: resolved.data ?? [],
    deadLetters: deadLetters.slice(0, DEAD_LETTERS_SHOWN),
    moreDeadLetters: deadLetters.length > DEAD_LETTERS_SHOWN,
    settledDeadLetters: settled.data ?? [],
  };
}

// The founders' actions -----------------------------------------------------------------------------

export const ADMIN_MESSAGES = {
  notFounder: 'Only the founders can do this.',
  settled: 'Someone has already acted on this dead letter. The page now shows where it stands.',
  invalid: 'That action is not available.',
  failed: 'That did not work. Try again in a moment.',
} as const;

export type OpsResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** A refusal of one of the founders' functions, in words. */
export function refusedOps(error: { readonly code?: string }): OpsResult {
  switch (error.code) {
    case '42501':
      return { ok: false, error: ADMIN_MESSAGES.notFounder };
    case 'P0002':
      return { ok: false, error: ADMIN_MESSAGES.settled };
    case '22023':
      return { ok: false, error: ADMIN_MESSAGES.invalid };
    default:
      return { ok: false, error: ADMIN_MESSAGES.failed };
  }
}

/** Asks the workers' monitor to retry or discard a dead letter; it applies the decision within minutes. */
export async function requestDeadLetterAction(
  supabase: AppSupabase,
  id: string,
  action: 'retry' | 'discard',
): Promise<OpsResult> {
  const { error } = await supabase.rpc('request_dead_letter_action', { p_id: id, p_action: action });
  return error ? refusedOps(error) : { ok: true };
}

/** Lifts the pause after 40200, 40210 or 40207, once the balance or the allow-list is fixed. */
export async function resumeSubmissions(supabase: AppSupabase): Promise<OpsResult> {
  const { error } = await supabase.rpc('resume_submissions');
  return error ? refusedOps(error) : { ok: true };
}

/** Marks an alert resolved; the monitor raises it again if the problem is still there. */
export async function resolveAlert(supabase: AppSupabase, id: string): Promise<OpsResult> {
  const { error } = await supabase.rpc('resolve_ops_alert', { p_id: id });
  return error ? refusedOps(error) : { ok: true };
}
