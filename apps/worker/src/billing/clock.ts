import { plansWithSteps, takeSteps } from '@cq/db/pipeline';
import type { BillingDeps } from './deps';

/*
 * What time does to the plans that are paid for (step 15 sections 4.5 to 4.8; F8-11 to F8-14): periods begin,
 * renewals are asked for or fall behind, tracking pauses, and plans that were cancelled end. The rule is
 * `nextStep` in `packages/billing`.
 */

/** Takes the steps that are due; how many. One plan that cannot be stepped on holds up no other. */
export async function stepPlans({ db, now, log }: BillingDeps, errors: unknown[]): Promise<number> {
  let steps = 0;
  for (const workspaceId of await plansWithSteps(db, now()))
    try {
      const taken = await takeSteps(db, workspaceId, now());
      if (taken.length > 0) log.info(`billing: the plan of ${workspaceId}: ${taken.join(', ')}`);
      steps += taken.length;
    } catch (error) {
      log.warn(`billing: the plan of ${workspaceId} could not be stepped on`);
      errors.push(error);
    }
  return steps;
}
