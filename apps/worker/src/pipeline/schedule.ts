import { openDueChecks, type ScheduleSummary } from '@cq/db/pipeline';
import type { PipelineContext } from './context';

/**
 * The `checks-due` job (step 08 section 4.1; F2-06): opens the tracking checks due in this hour and
 * the catch-up hours before it, and requests their runs on the standard queue; the `submit-due`
 * job posts them, up to 100 tasks a call. Without DataForSEO settings the tasks simply wait.
 */
export async function checksDue(ctx: Pick<PipelineContext, 'db' | 'now' | 'log'>): Promise<ScheduleSummary> {
  const summary = await openDueChecks(ctx.db, ctx.now());
  if (summary.opened > 0 || summary.deferred > 0 || summary.remarked > 0)
    ctx.log.info(
      `checks-due: opened ${summary.opened} checks (${summary.runs} runs) of ${summary.due} due; ${summary.remarked} prompts re-marked; ${summary.deferred} left for the next run`,
    );
  return summary;
}
