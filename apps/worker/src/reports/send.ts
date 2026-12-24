import { DELIVERY_TAG, oneClickUnsubscribePath, reportLinkPath, unsubscribePath } from '@cq/core';
import {
  cancelStoppedDeliveries,
  claimDelivery,
  failDelivery,
  failDueDeliveries,
  noteSent,
  type DeliveryToSend,
} from '@cq/db/pipeline';
import { reportEmail } from '@cq/emails';
import { REPORTS_MAILBOX, type EmailMessage } from '@cq/emails/transport';
import { readClientReport, readReportBranding, reportEmailWords, reportFileName } from '@cq/reports';
import type { ReportDeps } from './deps';
import { refusalWords } from './mailer';

/*
 * The emails that bring a report (step 13 section 4.5; F6-10, SP-29): from the agency's own sender name,
 * to each reader at 9:00 on their own clock, with the link, and on a monthly report the PDF as well. The
 * database says which are due; one that the mail service cannot take now is tried again for a day.
 */

const EMAILS_PER_LOOK = 100;
const DAY_MS = 86_400_000;
/** Tries before a day counts as a day of trying, and not as a day this worker was away. */
const TRIES_AT_LEAST = 5;
/** After this many tries an email goes without a PDF that storage does not hand over. */
const PDF_TRIES = 3;

/** Why an email did not go, as the Reports page says it after "Not sent". */
export const NOT_SENT = {
  no_email: 'this deployment has no email service set up yet. Share the link instead.',
  refused: 'the mail service refused it. Check that the address is spelled right.',
  gave_up: 'the mail service could not take it for a day. Send it again from here.',
  unreadable: 'the report could not be read. Generate it again.',
} as const;

/** Sends what is due, one after another. */
export async function sendReports(deps: ReportDeps, errors: unknown[]): Promise<number> {
  const { db, mail } = deps;
  await cancelStoppedDeliveries(db);
  if (mail === null) {
    await failDueDeliveries(db, deps.now(), NOT_SENT.no_email);
    return 0;
  }
  const pdfs = pdfReader(deps);
  let sent = 0;
  for (let count = 0; count < EMAILS_PER_LOOK && !mail.resting(); count += 1) {
    const delivery = await claimDelivery(db, deps.now());
    if (delivery === null) break;
    try {
      if (await sendDelivery(deps, delivery, pdfs)) sent += 1;
    } catch (error) {
      // It is tried again once its claim has gone stale.
      deps.log.warn(`reports: email ${delivery.id} was not sent, attempt ${delivery.attempt}`);
      errors.push(error);
    }
  }
  return sent;
}

async function sendDelivery(
  deps: ReportDeps,
  delivery: DeliveryToSend,
  pdfs: (key: string) => Promise<Uint8Array>,
): Promise<boolean> {
  const { db, mail, log } = deps;
  let pdf: Uint8Array | null = null;
  if (delivery.pdfKey !== null)
    try {
      pdf = await pdfs(delivery.pdfKey);
    } catch (error) {
      if (delivery.attempt < PDF_TRIES) throw error;
      log.warn(`reports: email ${delivery.id} goes without its PDF`);
    }
  const message = messageFor(deps, delivery, pdf);
  if (message === null) {
    await failDelivery(db, delivery.id, NOT_SENT.unreadable);
    return false;
  }
  // The key is the email's own: however often it is tried, the reader gets it once.
  const outcome = await mail!.send(message, `report-delivery/${delivery.id}`);
  const now = deps.now();
  if (outcome.ok) {
    await noteSent(db, delivery.id, { providerId: outcome.id, withPdf: pdf !== null }, now);
    return true;
  }
  const words = refusalWords(outcome);
  if (outcome.reason === 'refused') {
    log.warn(`reports: email ${delivery.id} was refused (${words})`);
    await failDelivery(db, delivery.id, NOT_SENT.refused);
    return false;
  }
  if (delivery.attempt >= TRIES_AT_LEAST && now.getTime() - delivery.dueAt.getTime() >= DAY_MS)
    // The others that have waited as long met the same trouble.
    await failDueDeliveries(db, new Date(now.getTime() - DAY_MS), NOT_SENT.gave_up);
  throw new Error(`the mail service did not take a report's email (${words})`);
}

/** The email itself; null when the report or its branding cannot be read. */
function messageFor(
  { appUrl }: ReportDeps,
  delivery: DeliveryToSend,
  pdf: Uint8Array | null,
): EmailMessage | null {
  const report = readClientReport(delivery.report);
  const branding = readReportBranding(delivery.branding);
  if (!report || !branding) return null;
  const at = (path: string): string => new URL(path, appUrl).href;
  const content = reportEmail({
    sender: { name: branding.name, accent: branding.accent, footer: branding.footer },
    client: report.client,
    recipient: delivery.name,
    ...reportEmailWords(report),
    reportUrl: at(reportLinkPath(delivery.agencyPath, delivery.token)),
    unsubscribeUrl: at(unsubscribePath(delivery.unsubscribeToken)),
    pdfAttached: pdf !== null,
  });
  return {
    to: delivery.email,
    ...content,
    fromName: branding.sender,
    mailbox: REPORTS_MAILBOX,
    replyTo: branding.replyTo,
    headers: {
      // A mail app's own button for it (RFC 8058): one click, no page, no sign-in.
      'List-Unsubscribe': `<${at(oneClickUnsubscribePath(delivery.unsubscribeToken))}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    ...(pdf ? { attachments: [{ filename: reportFileName(report), content: pdf }] } : {}),
    // What comes back with every word about this email: its row, and nothing about the person.
    tags: { [DELIVERY_TAG]: delivery.id },
  };
}

/** A report's readers get the same file, so one look reads it from storage once. */
function pdfReader({ files }: ReportDeps): (key: string) => Promise<Uint8Array> {
  let last: { readonly key: string; readonly pdf: Uint8Array } | null = null;
  return async (key) => {
    if (last?.key !== key) {
      const file = await files.getFile(key);
      if (!file) throw new Error('a report’s PDF is not in storage');
      last = { key, pdf: file.body };
    }
    return last.pdf;
  };
}
