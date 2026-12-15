import {
  ENGINES,
  FAILURE_RATE_ALERT,
  FAILURE_RATE_WINDOW_HOURS,
  QUEUE_DELAY_ALERT_SECONDS,
  balanceLow,
  failureRate,
  failureRateAlarming,
  formatMicros,
  queueDelayed,
  spendOverBudget,
} from '@cq/core';
import {
  deadLetterRequests,
  engineOutcomesSince,
  insertSnapshot,
  openDeadLetters,
  raiseAlert,
  resolveAlertsExcept,
  settleDeadLetter,
  spendSince,
  type AlertKind,
  type QueueSnapshot,
} from '@cq/db/pipeline';
import type { PipelineContext } from './context';

/** What the monitor needs from BullMQ, so it can be tested without Redis. */
export interface QueueOps {
  /** Depth, oldest waiting job and whether a processor works it yet, per queue. */
  stats(): Promise<Record<string, QueueSnapshot>>;
  /** Puts a failed job back to run again; false when the job no longer exists. */
  retry(queue: string, jobId: string): Promise<boolean>;
  /** Removes a failed job; false when it no longer exists. */
  discard(queue: string, jobId: string): Promise<boolean>;
}

export interface MonitorSummary {
  readonly balanceMicros: number | null;
  readonly dailySpendMicros: number;
  readonly firing: readonly string[];
  readonly deadLetterActions: number;
}

interface Firing {
  readonly subject: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

/**
 * The `monitor` job, every 5 minutes (sections 4.7 and 4.8): carries out the founders' dead-letter
 * requests, records what /admin shows (queues, balance, daily spend, failure rate per engine, dead
 * letters), and raises or resolves the alerts. Each alert goes to the founders once, never to
 * customers (SP-31).
 */
export async function monitor(ctx: PipelineContext, queues: QueueOps): Promise<MonitorSummary> {
  const now = ctx.now();

  let deadLetterActions = 0;
  for (const request of await deadLetterRequests(ctx.db)) {
    if (request.state === 'retry_requested') {
      await queues.retry(request.queue, request.job_id);
      await settleDeadLetter(ctx.db, request.id, 'retried', now);
    } else {
      await queues.discard(request.queue, request.job_id);
      await settleDeadLetter(ctx.db, request.id, 'discarded', now);
    }
    deadLetterActions++;
  }

  const stats = await queues.stats();
  let balanceMicros: number | null = null;
  let balanceRead = false;
  if (ctx.dataforseo) {
    try {
      balanceMicros = await ctx.dataforseo.balanceMicros();
      balanceRead = balanceMicros !== null;
    } catch (error) {
      ctx.log.warn(
        `monitor: the DataForSEO balance was not read (${error instanceof Error ? error.message : 'error'})`,
      );
    }
  }
  const day = now.toISOString().slice(0, 10);
  const dailySpendMicros = await spendSince(ctx.db, new Date(`${day}T00:00:00.000Z`));
  const budget = ctx.settings.dailyBudgetMicros;
  const outcomes = await engineOutcomesSince(
    ctx.db,
    new Date(now.getTime() - FAILURE_RATE_WINDOW_HOURS * 3_600_000),
  );
  const failureRates = Object.fromEntries(
    ENGINES.map((engine) => [engine, { ...outcomes[engine], rate: failureRate(outcomes[engine]) }]),
  );
  await insertSnapshot(ctx.db, {
    takenAt: now,
    queues: stats,
    balanceMicros,
    dailySpendMicros,
    dailyBudgetMicros: budget,
    failureRates,
    deadLetters: await openDeadLetters(ctx.db),
  });

  const firing: string[] = [];
  const settle = async (kind: AlertKind, alerts: readonly Firing[]): Promise<void> => {
    for (const alert of alerts) {
      const raised = await raiseAlert(ctx.db, { kind, ...alert }, now);
      if (raised.isNew) ctx.notify({ id: raised.id, kind, subject: alert.subject, message: alert.message });
      firing.push(alert.subject ? `${kind}:${alert.subject}` : kind);
    }
    await resolveAlertsExcept(
      ctx.db,
      kind,
      alerts.map((alert) => alert.subject),
      now,
    );
  };

  // An unread balance leaves its alert as it was: unknown is not "fine".
  if (balanceRead) {
    const threshold = ctx.settings.balanceAlertMicros;
    await settle(
      'balance_low',
      balanceLow(balanceMicros, threshold)
        ? [
            {
              subject: '',
              message: `DataForSEO balance is ${formatMicros(balanceMicros ?? 0)}, below ${formatMicros(threshold)}: top up before submissions stop.`,
              details: { balance_micros: balanceMicros, threshold_micros: threshold },
            },
          ]
        : [],
    );
  }
  await settle(
    'daily_spend',
    spendOverBudget(dailySpendMicros, budget)
      ? [
          {
            subject: day,
            message: `Spend today (${day} UTC) is ${formatMicros(dailySpendMicros)}, over the daily budget of ${formatMicros(budget)}.`,
            details: { spend_micros: dailySpendMicros, budget_micros: budget },
          },
        ]
      : [],
  );
  await settle(
    'failure_rate',
    ENGINES.filter((engine) => failureRateAlarming(outcomes[engine])).map((engine) => ({
      subject: engine,
      message: `${engine}: ${outcomes[engine].failed} of ${outcomes[engine].finished} tasks failed in the past ${FAILURE_RATE_WINDOW_HOURS} hours (alert at ${Math.round(FAILURE_RATE_ALERT * 100)}%).`,
      details: { ...outcomes[engine] },
    })),
  );
  await settle(
    'queue_delay',
    Object.entries(stats)
      .filter(([, queue]) => queue.processed && queueDelayed(queue.oldest_waiting_seconds))
      .map(([name, queue]) => ({
        subject: name,
        message: `The ${name} queue's oldest job has waited ${Math.round((queue.oldest_waiting_seconds ?? 0) / 60)} minutes (alert at ${QUEUE_DELAY_ALERT_SECONDS / 60}).`,
        details: { waiting: queue.waiting, oldest_waiting_seconds: queue.oldest_waiting_seconds },
      })),
  );

  return { balanceMicros, dailySpendMicros, firing, deadLetterActions };
}
