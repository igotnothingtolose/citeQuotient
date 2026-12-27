import { noticeWords } from '@cq/billing';
import { DELIVERY_TAG, type EmailEvent } from '@cq/core';
import {
  claimBillingNotice,
  fileBillingNotices,
  loseBillingNotice,
  noteBillingNoticeSent,
  type BillingNoticeToSend,
} from '@cq/db/pipeline';
import { billingEmail } from '@cq/emails';
import { BILLING_MAILBOX } from '@cq/emails/transport';
import { refusalWords } from '../reports/mailer';
import { tellFounders, type BillingDeps } from './deps';

/*
 * The emails about a plan, to the workspace's Owner alone (step 15 sections 4.5 to 4.8; F8-11 to F8-14,
 * SP-33): a renewal to pay, one that was not paid, tracking that paused, and data that is to be deleted. One
 * that the mail service cannot take now is tried again for as long as it is due.
 */

const EMAILS_PER_LOOK = 50;

/** Files what is due and sends it, one after another. Without a mail service nothing is filed. */
export async function sendNotices(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, mail, now, log } = deps;
  if (mail === null) return 0;
  await fileBillingNotices(db, now());
  let sent = 0;
  for (let count = 0; count < EMAILS_PER_LOOK && !mail.resting(); count += 1) {
    const notice = await claimBillingNotice(db, now());
    if (notice === null) break;
    try {
      if (await sendNotice(deps, notice)) sent += 1;
    } catch (error) {
      log.warn(`billing: email ${notice.id} (${notice.kind}) was not sent`);
      errors.push(error);
    }
  }
  return sent;
}

async function sendNotice(deps: BillingDeps, notice: BillingNoticeToSend): Promise<boolean> {
  const { db, mail, appUrl, product, now } = deps;
  const { id, workspaceId, state, to, replyTo, pageUrl } = notice;
  if (to === null) {
    await lose(deps, id, 'The workspace has no Owner to write to.');
    return false;
  }
  const { button, ...words } = noticeWords(state, notice, now());
  const at = (path: string): string => new URL(`/w/${workspaceId}/${path}`, appUrl).href;
  const billingUrl = at('billing');
  const url = { page: pageUrl ?? billingUrl, billing: billingUrl, settings: at('settings') }[button.to];
  const email = billingEmail({
    product: product.name,
    workspaceName: state.workspace,
    ...words,
    button: { label: button.label, url },
    billingUrl: button.to === 'page' ? billingUrl : null,
  });
  // The key is the email's own: however often it is tried, the Owner gets it once.
  const outcome = await mail!.send(
    { to, ...email, mailbox: BILLING_MAILBOX, replyTo, tags: { [DELIVERY_TAG]: id } },
    `billing-notice/${id}`,
  );
  if (outcome.ok) {
    await noteBillingNoticeSent(db, id, now());
    return true;
  }
  if (outcome.reason === 'refused') {
    await lose(deps, id, `The mail service refused it (${refusalWords(outcome)}).`);
    return false;
  }
  throw new Error(`the mail service did not take an email about a plan (${refusalWords(outcome)})`);
}

/** One did not arrive. The founders hear of it once a workspace, because its data is kept until one does. */
async function lose(deps: BillingDeps, id: string, failure: string): Promise<boolean> {
  const workspaceId = await loseBillingNotice(deps.db, id, failure);
  if (workspaceId === null) return false;
  await tellFounders(
    deps,
    `notice ${workspaceId}`,
    `An email about its plan did not reach the Owner of workspace ${workspaceId}, whose data is not deleted before one does`,
    { workspace_id: workspaceId },
  );
  return true;
}

/** What became of one after the mail service took it. Only one that came back changes anything. */
export async function noteNoticeEvent(
  deps: BillingDeps,
  { kind, delivery, detail }: EmailEvent,
): Promise<{ readonly outcome: 'lost' | 'nothing' }> {
  const cameBack = kind === 'bounced' || kind === 'failed';
  const isLost = cameBack && (await lose(deps, delivery, detail ?? 'It came back.'));
  return { outcome: isLost ? 'lost' : 'nothing' };
}
