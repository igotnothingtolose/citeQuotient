import { NOISE_MIN_WEEKS, weekKey } from '@cq/core';
import {
  claimMetricRequest,
  computeMetricWeek,
  currentNoiseParams,
  estimateNoiseFromChecks,
  finishMetricRequest,
  requestMetricWeeks,
  storeNoiseEstimates,
  weeksReading,
  type Db,
} from '@cq/db/pipeline';

/*
 * The metrics jobs (step 06 sections 4.4 and 4.6). Every minute, `metrics-due` computes the project
 * weeks whose requests have been quiet for a minute (a check closed, or an extraction of a closed
 * check changed) with the metric layer, stores their rows, and files the weeks after whose verdicts
 * read them. Once a month, `noise-estimate` re-estimates ρ and σ from the tracked weekly checks.
 */

/** A request is computed once nothing has joined it for this long, so late extractions come together. */
export const METRICS_QUIET_MS = 60_000;
/** A request a worker started this long ago and never finished is taken again. */
export const METRICS_STALE_MS = 30 * 60_000;
/** Weeks computed in one run at most; the rest wait for the next minute. */
export const METRIC_WEEKS_PER_RUN = 20;

export interface MetricsDeps {
  /** The service connection (workers only, SP-05). */
  readonly db: Db;
  readonly now: () => Date;
  readonly log: Pick<Console, 'info' | 'warn' | 'error'>;
}

export interface MetricsOutcome {
  readonly weeks: number;
  readonly rows: number;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'unknown error');

/** Computes the weeks whose requests are due (section 4.6). */
export async function computeDue(deps: MetricsDeps): Promise<MetricsOutcome> {
  const { db } = deps;
  const total = { weeks: 0, rows: 0 };
  // The same parameters for every week of the run.
  const noise = await currentNoiseParams(db);
  for (let run = 0; run < METRIC_WEEKS_PER_RUN; run += 1) {
    const now = deps.now();
    const claimed = await claimMetricRequest(db, {
      quietBefore: new Date(now.getTime() - METRICS_QUIET_MS),
      staleBefore: new Date(now.getTime() - METRICS_STALE_MS),
      now,
    });
    if (!claimed) break;
    let rows = 0;
    try {
      const computed = await computeMetricWeek(db, claimed.projectId, claimed.week, deps.now(), noise);
      rows = computed.rows;
      // The weeks after this one compare with it: their verdicts are computed again.
      const later = await weeksReading(db, claimed.projectId, claimed.week);
      await requestMetricWeeks(db, claimed, later, 'metric_values');
    } catch (error) {
      await finishMetricRequest(db, claimed.id, { rows, error: messageOf(error) }, deps.now());
      throw error;
    }
    await finishMetricRequest(db, claimed.id, { rows, error: null }, deps.now());
    total.weeks += 1;
    total.rows += rows;
  }
  return total;
}

export interface NoiseOutcome {
  /** Estimates stored; 0 before 4 weeks of data, when the defaults stay in use. */
  readonly stored: number;
  readonly weeks: number;
  readonly projects: number;
}

/**
 * Re-estimates the noise parameters from the tracked weekly checks of the weeks before this one
 * (section 4.4, F7-10), storing them once the data spans 4 weeks.
 */
export async function estimateNoise(deps: MetricsDeps): Promise<NoiseOutcome> {
  const now = deps.now();
  const result = await estimateNoiseFromChecks(deps.db, { until: weekKey(now) });
  if (result.weeks.length < NOISE_MIN_WEEKS) {
    deps.log.info(
      `noise-estimate: ${result.weeks.length} of ${NOISE_MIN_WEEKS} weeks of tracked checks; the defaults stay in use`,
    );
    return { stored: 0, weeks: result.weeks.length, projects: result.projects };
  }
  const stored = await storeNoiseEstimates(deps.db, result.estimates, 'tracking', now);
  return { stored, weeks: result.weeks.length, projects: result.projects };
}
