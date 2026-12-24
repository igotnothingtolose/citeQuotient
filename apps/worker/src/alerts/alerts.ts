import { cancelStoppedAlerts } from '@cq/db/pipeline';
import { oneAtATime, throwAny } from '../parts';
import type { AlertDeps } from './deps';
import { judgeChecks, type Resting } from './judge';
import { emailAlerts, postAlerts } from './send';
import { tellOfLostSlacks } from './slack-lost';

/*
 * What alerts need next (step 14; F7-01, F7-05, F7-06). One job looks every half a minute; all state is
 * in the database, so the next look, on this worker or another, carries on where a restart left off. A
 * look that is held up, by a Slack that does not answer say, holds up the other parts for that look alone:
 * the next one passes over the busy part.
 */

export interface AlertsSummary {
  /** Checks the rules ran over. */
  readonly judged: number;
  /** Messages that went. */
  readonly sent: number;
  /** Workspaces told that their Slack is gone. */
  readonly told: number;
}

export function alertsJob(deps: AlertDeps): () => Promise<AlertsSummary> {
  const resting: Resting = new Map();
  const judge = oneAtATime((errors) => judgeChecks(deps, resting, errors));
  const cancel = oneAtATime(() => cancelStoppedAlerts(deps.db));
  const post = oneAtATime((errors) => postAlerts(deps, errors));
  const email = oneAtATime((errors) => emailAlerts(deps, errors));
  const tell = oneAtATime(() => tellOfLostSlacks(deps));

  return async () => {
    const errors: unknown[] = [];
    // What a check found goes out in the same look, and so does by email what Slack does not take.
    const judged = await judge(errors);
    await cancel(errors);
    const posted = await post(errors);
    const emailed = await email(errors);
    const told = await tell(errors);
    throwAny(errors, 'several steps of the alerts failed');
    return { judged, sent: posted + emailed, told };
  };
}
