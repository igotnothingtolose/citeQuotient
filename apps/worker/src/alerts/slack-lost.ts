import { alertSettingsPath } from '@cq/alerts';
import type { SlackLost } from '@cq/core';
import {
  claimLostSlacks,
  loseSlack,
  releaseLostSlack,
  slackConnectionsTo,
  type LostSlack,
} from '@cq/db/pipeline';
import { slackLostEmail } from '@cq/emails';
import { failureWords } from '@cq/slack';
import { refusalWords } from '../reports/mailer';
import type { AlertDeps } from './deps';

/*
 * A Slack that takes our access back (step 14 sections 4.4 and 4.7; SP-30): its alerts go by email from
 * then on, and the Owner and the Admins are told. We hear of it from Slack, or when it refuses a message.
 */

/** Slack says that our app was removed, or a token revoked, in one of its workspaces. */
export async function noteSlackLost(
  { db, slack, now }: Pick<AlertDeps, 'db' | 'slack' | 'now'>,
  event: SlackLost,
): Promise<{ readonly lost: number }> {
  let lost = 0;
  for (const connection of await slackConnectionsTo(db, event.team)) {
    // Connected again since: the event is about the time before.
    if (connection.connectedAt > new Date(event.at)) continue;
    const token = slack.open?.(connection.tokenBox, connection.workspaceId) ?? null;
    if (token !== null) {
      const checked = await slack.check(token);
      // The token of somebody else's was revoked, and ours still works.
      if (checked.ok) continue;
      if (checked.kind !== 'connection')
        throw new Error(`Slack did not say whether a token works (${checked.error})`);
    }
    if (await loseSlack(db, connection, { error: event.reason, words: failureWords(event.reason) }, now()))
      lost += 1;
  }
  return { lost };
}

/** The mail service sends the same notice once. */
const noticeKey = (lost: LostSlack, userId: string): string =>
  `slack-lost/${lost.workspaceId}/${lost.lostAt.getTime()}/${userId}`;

/** Emails the Owner and the Admins about every Slack lost since the last look. */
export async function tellOfLostSlacks(deps: AlertDeps): Promise<number> {
  const { db, mail, appUrl, product } = deps;
  if (mail === null || mail.resting()) return 0;
  let told = 0;
  for (const lost of await claimLostSlacks(db, deps.now())) {
    const email = slackLostEmail({
      product: product.name,
      workspaceName: lost.workspaceName,
      slackName: lost.teamName,
      reason: failureWords(lost.reason),
      projects: lost.projects,
      url: new URL(alertSettingsPath(`/w/${lost.workspaceId}`, null), appUrl).href,
    });
    let again = false;
    for (const person of lost.tell) {
      if (mail.resting()) {
        again = true;
        break;
      }
      const outcome = await mail.send({ to: person.email, ...email }, noticeKey(lost, person.userId));
      if (outcome.ok) continue;
      deps.log.warn(`alerts: a notice about Slack was not sent (${refusalWords(outcome)})`);
      // One that is refused will never go; the Alerts page says the same.
      if (outcome.reason !== 'refused') again = true;
    }
    if (again) await releaseLostSlack(db, lost);
    else told += 1;
  }
  return told;
}
