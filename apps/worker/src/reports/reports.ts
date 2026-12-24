import type { ReportDeps } from './deps';
import { fileReports, makeReports } from './make';
import { tellOfPauses } from './pauses';
import { printReports } from './print';
import { sendReports } from './send';

/*
 * What client reports need next (step 13; F6-06, F6-07, F6-10, F6-14). One job looks every few seconds;
 * all state is in the database, so the next look, on this worker or another, carries on where a restart
 * left off. Looks can overlap, so whatever one takes up it claims first.
 */

export interface ReportsSummary {
  /** Reports whose day has come. */
  readonly filed: number;
  readonly made: number;
  readonly printed: number;
  /** Emails that went. */
  readonly sent: number;
  /** Paused addresses whose agency was told. */
  readonly told: number;
}

/** Schedules are looked at this often: they are due by the hour. */
const SCHEDULES_EVERY_MS = 60_000;

export function reportsJob(deps: ReportDeps): () => Promise<ReportsSummary> {
  let schedulesAt = Number.NEGATIVE_INFINITY;
  const file = oneAtATime((errors) => {
    const now = deps.now().getTime();
    if (now - schedulesAt < SCHEDULES_EVERY_MS) return Promise.resolve(0);
    schedulesAt = now;
    return fileReports(deps, errors);
  });
  const make = oneAtATime((errors) => makeReports(deps, errors));
  const print = oneAtATime((errors) => printReports(deps, errors));
  const send = oneAtATime((errors) => sendReports(deps, errors));
  const tell = oneAtATime(() => tellOfPauses(deps));

  return async () => {
    const errors: unknown[] = [];
    const filed = await file(errors);
    const [made, printed, sent, told] = await Promise.all([
      make(errors),
      print(errors),
      send(errors),
      tell(errors),
    ]);
    // The job fails so Sentry hears of it; what can be tried again is due at a later look.
    if (errors.length === 1 && errors[0] instanceof Error) throw errors[0];
    if (errors.length > 0) throw new AggregateError(errors, 'several steps of the client reports failed');
    return { filed, made, printed, sent, told };
  };
}

type Part = (errors: unknown[]) => Promise<number>;

/**
 * One part of the work, by itself: a report that takes minutes to make holds up no email. A part that is
 * still busy from the look before is left to it, so one worker holds one report's answers in memory at a
 * time.
 */
function oneAtATime(part: Part): Part {
  let busy = false;
  return async (errors) => {
    if (busy) return 0;
    busy = true;
    try {
      return await part(errors);
    } catch (error) {
      errors.push(error);
      return 0;
    } finally {
      busy = false;
    }
  };
}
