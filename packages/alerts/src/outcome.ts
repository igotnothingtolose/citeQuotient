import { z } from 'zod';
import { ALERT_TELLINGS, ENGINES } from '@cq/core';
import type { Verdict } from './judge';
import type { SeriesOutcome } from './series';
import type { Settlement } from './settle';

/**
 * What the rules made of one check, kept with it (F7-07, F7-08): the Alerts page shows from it how much
 * there is still to learn, and we see from it why nothing was said.
 */

const SERIES_OUTCOMES = [
  'fires',
  'no_alert',
  'learning',
  'low_coverage',
  'partial',
  'held',
] as const satisfies readonly SeriesOutcome[];

const checkOutcome = z.object({
  /** Whether alerts were on for everybody; while they are off nothing that was found is kept (S14-20). */
  live: z.boolean(),
  muted: z.boolean(),
  /** Empty when no headline question was asked. */
  series: z.array(
    z.object({
      engine: z.enum(ENGINES).nullable(),
      outcome: z.enum(SERIES_OUTCOMES),
      /** Checks the learning state lasts at least. */
      checks_left: z.number().int().nonnegative(),
      /** The normal swing is not measured yet, so more checks alone do not end the learning (F7-08). */
      swing_unknown: z.boolean(),
    }),
  ),
  /** What it found, and how each was told; null when it was not. */
  found: z.array(z.object({ key: z.string(), told: z.enum(ALERT_TELLINGS).nullable() })),
});
export type CheckOutcome = z.infer<typeof checkOutcome>;

export function outcomeOf(
  verdict: Pick<Verdict, 'series'>,
  settlement: Pick<Settlement, 'found'>,
  state: Pick<CheckOutcome, 'live' | 'muted'>,
): CheckOutcome {
  return {
    live: state.live,
    muted: state.muted,
    series: verdict.series.map(({ engine, outcome, judgement }) => ({
      engine,
      outcome,
      checks_left: judgement.checks_left,
      swing_unknown: judgement.swing_unknown,
    })),
    found: settlement.found.map(({ finding, told }) => ({
      key: finding.key,
      told: state.live ? told : null,
    })),
  };
}

/** A stored outcome read back; null when it is not one, so a screen shows nothing rather than guessing. */
export function readCheckOutcome(stored: unknown): CheckOutcome | null {
  const read = checkOutcome.safeParse(stored);
  return read.success ? read.data : null;
}
