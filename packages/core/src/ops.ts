/**
 * The numbers behind the founders' operations view and alerts (step 04 section 4.8): the cost
 * split of a shared answer, failure rates per engine and the alert thresholds. They live in the
 * metric layer like every other number the app shows (SP-34). Money is in whole micros
 * (millionths of the currency unit, decision S04-02).
 */

/**
 * Splits a cost across the links that share one answer (section 4.8, a proposal): every link gets
 * the same whole number of micros and the first link also takes the remainder, so the parts always
 * add up to the cost exactly.
 */
export function splitCostEvenly(totalMicros: number, parts: number): number[] {
  if (!Number.isInteger(totalMicros) || totalMicros < 0)
    throw new RangeError('the cost must be whole micros');
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError('a cost is split across at least one link');
  const share = Math.floor(totalMicros / parts);
  return Array.from({ length: parts }, (_, index) =>
    index === 0 ? totalMicros - share * (parts - 1) : share,
  );
}

/** Tasks of one engine that ended in the rolling window, and how many of them failed. */
export interface EngineOutcomes {
  /** Tasks that ended: collected, or failed for good (a task replaced by its retry is not counted). */
  readonly finished: number;
  /** Ended without an answer, or with an answer whose status is "error". */
  readonly failed: number;
}

/**
 * The `ops_flags` key that pauses every submission after DataForSEO answers 40200, 40210 or 40207;
 * the founders' `resume_submissions` clears it. The workers and /admin both read it.
 */
export const SUBMISSIONS_PAUSED_FLAG = 'submissions_paused';

/** How often the workers' monitor checks the alerts and writes the snapshot /admin shows. */
export const MONITOR_EVERY_SECONDS = 5 * 60;

/** The rolling window for failure rates. */
export const FAILURE_RATE_WINDOW_HOURS = 6;
/** Below this many finished tasks a rate says too little to alert on. */
export const FAILURE_RATE_MIN_FINISHED = 20;
/** The share of failed tasks that raises an alert. */
export const FAILURE_RATE_ALERT = 0.2;
/** How long the oldest waiting job may wait before the queue counts as delayed. */
export const QUEUE_DELAY_ALERT_SECONDS = 15 * 60;

/** The share of finished tasks that failed; null when none finished, which is "not enough runs", not 0%. */
export function failureRate(outcomes: EngineOutcomes): number | null {
  return outcomes.finished === 0 ? null : outcomes.failed / outcomes.finished;
}

export function failureRateAlarming(outcomes: EngineOutcomes): boolean {
  const rate = failureRate(outcomes);
  return rate !== null && outcomes.finished >= FAILURE_RATE_MIN_FINISHED && rate >= FAILURE_RATE_ALERT;
}

/** True when the day's spend has reached the budget; with no budget there is nothing to exceed. */
export function spendOverBudget(spentMicros: number, budgetMicros: number | null): boolean {
  return budgetMicros !== null && spentMicros >= budgetMicros;
}

/** True when the balance is below the threshold; an unknown balance raises nothing here. */
export function balanceLow(balanceMicros: number | null, thresholdMicros: number): boolean {
  return balanceMicros !== null && balanceMicros < thresholdMicros;
}

/** True when a queue's oldest waiting job has waited past the threshold. */
export function queueDelayed(oldestWaitingSeconds: number | null): boolean {
  return oldestWaitingSeconds !== null && oldestWaitingSeconds >= QUEUE_DELAY_ALERT_SECONDS;
}

/** Whole micros as dollars, exactly: 1,200 is "$0.0012", 108,000 "$0.108", 2,500,000 "$2.50". */
export function formatMicros(micros: number): string {
  const sign = micros < 0 ? '-' : '';
  const abs = Math.abs(Math.round(micros));
  const whole = Math.floor(abs / 1_000_000);
  const fraction = String(abs % 1_000_000)
    .padStart(6, '0')
    .replace(/0+$/, '')
    .padEnd(2, '0');
  return `${sign}$${whole}.${fraction}`;
}
