import type { ReportDeps } from './deps';
import { tellOfPauses } from './pauses';

/*
 * What client reports need next (step 13; F6-06, F6-10, F6-14). One job looks every few seconds; all
 * state is in the database, so the next look, on this worker or another, carries on where a restart left
 * off. Looks can overlap, so whatever one takes up it claims first.
 */

export interface ReportsSummary {
  /** Paused addresses whose agency was told. */
  readonly told: number;
}

export const reportsJob =
  (deps: ReportDeps): (() => Promise<ReportsSummary>) =>
  async () => ({ told: await tellOfPauses(deps) });
