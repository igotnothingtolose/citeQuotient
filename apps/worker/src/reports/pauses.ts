import { createHash } from 'node:crypto';
import type { EmailEvent } from '@cq/core';
import {
  claimPauses,
  recordEmailEvent,
  releasePause,
  type EmailEventResult,
  type PauseToTell,
} from '@cq/db/pipeline';
import { pausedEmail } from '@cq/emails';
import type { ReportDeps } from './deps';
import { refusalWords } from './mailer';

/*
 * An address that bounces, or calls a report spam, gets no more of them, and its agency is told (step 13
 * section 4.9; F6-14, S13-09). The pause is made as the mail service's word comes in; the notice follows
 * at the next look, and is tried again until it has gone.
 */

/** Notes what became of one email, as the pingback service queued it. */
export async function noteEmailEvent(
  deps: Pick<ReportDeps, 'db' | 'now' | 'log'>,
  event: EmailEvent,
): Promise<{ readonly outcome: EmailEventResult }> {
  const outcome = await recordEmailEvent(deps.db, event, deps.now());
  if (outcome === 'paused') deps.log.info(`reports: an address was paused (${event.kind})`);
  return { outcome };
}

/** The same notice is known by this to the mail service, which sends it once. It holds no address. */
const noticeKey = (pause: PauseToTell, userId: string): string => {
  const address = createHash('sha256').update(pause.email).digest('hex').slice(0, 24);
  return `report-pause/${pause.workspaceId}/${address}/${pause.pausedAt.getTime()}/${userId}`;
};

/** Emails the Owner and the Admins about every address paused since the last look. */
export async function tellOfPauses(deps: ReportDeps): Promise<number> {
  const { db, mail, appUrl, product } = deps;
  if (mail === null || mail.resting()) return 0;
  const claimedAt = deps.now();
  let told = 0;
  for (const pause of await claimPauses(db, claimedAt)) {
    const email = pausedEmail({
      product: product.name,
      workspaceName: pause.workspaceName,
      address: pause.email,
      reason: pause.reason,
      projects: pause.projects.map((project) => project.name),
      detail: pause.note,
      url: new URL(`/w/${pause.workspaceId}/projects/${pause.projects[0]!.id}/reports`, appUrl).href,
    });
    let again = false;
    for (const person of pause.tell) {
      if (mail.resting()) {
        again = true;
        break;
      }
      const outcome = await mail.send({ to: person.email, ...email }, noticeKey(pause, person.userId));
      if (outcome.ok) continue;
      deps.log.warn(`reports: a pause notice was not sent (${refusalWords(outcome)})`);
      // One that is refused will never go; the Reports page says the same.
      if (outcome.reason !== 'refused') again = true;
    }
    if (again) await releasePause(db, pause, claimedAt);
    else told += 1;
  }
  return told;
}
