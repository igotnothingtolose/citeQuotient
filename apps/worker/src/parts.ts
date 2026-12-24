/*
 * A job that looks every few seconds has several parts to do: client reports (step 13) are made, printed
 * and emailed, alerts (step 14) are found and sent. The parts go on beside each other, and what goes wrong
 * in one is kept until all of them are done.
 */

/** One part of the work: how much it did, and what went wrong in `errors`. */
export type Part = (errors: unknown[]) => Promise<number>;

/**
 * One part by itself: work that takes minutes holds up no other part. A part that is still busy from the
 * look before is left to it, so one worker does it once at a time.
 */
export function oneAtATime(part: Part): Part {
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

/** Fails the job with what went wrong, so Sentry hears of it; what can be tried again is due at a later look. */
export function throwAny(errors: readonly unknown[], several: string): void {
  if (errors.length === 1 && errors[0] instanceof Error) throw errors[0];
  if (errors.length > 0) throw new AggregateError(errors, several);
}
