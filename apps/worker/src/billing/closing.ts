import { deleteUnusedTasks, deleteWorkspace, workspacesToDelete } from '@cq/db/pipeline';
import type { BillingDeps } from './deps';

/*
 * The end of a workspace (step 15 section 4.8; F8-14, SP-33): on the day its Owner chose, or 30 days after
 * its plan stopped, everything in it is deleted. The audits' job removes the stored files.
 */

/** Tasks looked at in one transaction, and the transactions of one look. */
const TASKS_AT_ONCE = 500;
const TRANSACTIONS_PER_LOOK = 40;

/** Deletes the workspaces whose day has come; how many. One that cannot be deleted holds up no other. */
export async function closeWorkspaces(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, now, log } = deps;
  let closed = 0;
  for (const workspaceId of await workspacesToDelete(db, now()))
    try {
      const deletion = await deleteWorkspace(db, workspaceId, now());
      if (deletion.outcome !== 'deleted') continue;
      closed += 1;
      log.info(`billing: the workspace ${workspaceId} is deleted`);
      if (deletion.slackTokenBox !== null) await giveUpSlack(deps, workspaceId, deletion.slackTokenBox);
    } catch (error) {
      log.warn(`billing: the workspace ${workspaceId} could not be deleted`);
      errors.push(error);
    }
  return closed;
}

/** We have no copy of the token left, so one that Slack does not take back is of no use to anybody. */
async function giveUpSlack(
  { giveUpSlack: giveUp, log }: BillingDeps,
  workspaceId: string,
  tokenBox: string,
): Promise<void> {
  if (!(await giveUp?.(tokenBox, workspaceId)))
    log.warn(`billing: Slack did not take back the token of the deleted workspace ${workspaceId}`);
}

/** Deletes the answers that only deleted workspaces had; how many tasks were looked at. */
export async function sweepTasks({ db }: BillingDeps): Promise<number> {
  let looked = 0;
  for (let round = 0; round < TRANSACTIONS_PER_LOOK; round += 1) {
    const taken = await deleteUnusedTasks(db, TASKS_AT_ONCE);
    looked += taken;
    if (taken < TASKS_AT_ONCE) break;
  }
  return looked;
}
