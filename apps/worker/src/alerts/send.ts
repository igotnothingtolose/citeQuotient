import { randomUUID } from 'node:crypto';
import {
  alertSettingsPath,
  composeMessage,
  INBOX_PATH,
  readFinding,
  slackContent,
  type AlertMessage,
  type AlertToTell,
} from '@cq/alerts';
import {
  claimAlertEmail,
  claimAlertPost,
  closeSlackChannel,
  emailInstead,
  failAlerts,
  failDueAlertEmails,
  loseSlack,
  noteAlertsSent,
  postponeAlerts,
  type AlertEmailToSend,
  type AlertMessageToSend,
  type AlertPostToSend,
} from '@cq/db/pipeline';
import { alertEmail } from '@cq/emails';
import { ALERTS_MAILBOX } from '@cq/emails/transport';
import { failureWords } from '@cq/slack';
import { refusalWords, type Mailer } from '../reports/mailer';
import type { AlertDeps } from './deps';

/*
 * The messages of the alerts (step 14 sections 4.3 and 4.4; F7-05, F7-06): one for each reader and each
 * channel, by email from our own domain or through our Slack app. What Slack does not take goes by email,
 * so that no alert is lost.
 */

const MESSAGES_PER_LOOK = 200;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Tries before an hour or a day counts as one of trying, and not as one this worker was away. */
const TRIES_AT_LEAST = 5;

/** Why an email did not go, as the Alerts page says it after "Not sent". */
export const NOT_SENT = {
  no_email: 'this deployment has no email service set up yet',
  refused: 'the mail service refused the address',
  gave_up: 'the mail service could not take it for a day',
  unreadable: 'its numbers could not be read',
} as const;

const refusal = (error: string) => ({ error, words: failureWords(error) });

/** Posts in Slack what is due there. */
export const postAlerts = (deps: AlertDeps, errors: unknown[]): Promise<number> =>
  sendDue(deps, errors, claimAlertPost, (message, words) => post(deps, message, words));

/** Emails what is due, while the mail service takes it. */
export async function emailAlerts(deps: AlertDeps, errors: unknown[]): Promise<number> {
  const { db, mail } = deps;
  if (mail === null) {
    await failDueAlertEmails(db, NOT_SENT.no_email, deps.now());
    return 0;
  }
  return sendDue(
    deps,
    errors,
    (...next) => (mail.resting() ? Promise.resolve(null) : claimAlertEmail(...next)),
    (message, words) => email(deps, mail, message, words),
  );
}

/** Takes what is due, one message after another, and sends each; how many went. */
async function sendDue<Message extends AlertMessageToSend>(
  { db, now, log }: AlertDeps,
  errors: unknown[],
  claim: (...next: Parameters<typeof claimAlertPost>) => Promise<Message | null>,
  send: (message: Message, words: AlertMessage) => Promise<boolean>,
): Promise<number> {
  let sent = 0;
  for (let count = 0; count < MESSAGES_PER_LOOK; count += 1) {
    const message = await claim(db, randomUUID(), now());
    if (message === null) break;
    try {
      const alerts = message.alerts.flatMap(({ project, rule, key, facts, told }): AlertToTell[] => {
        const finding = readFinding(rule, key, facts);
        return finding ? [{ project, finding, told }] : [];
      });
      if (alerts.length === 0) {
        await failAlerts(db, message.id, NOT_SENT.unreadable);
        continue;
      }
      const { id: workspace, agency } = message.workspace;
      if (await send(message, composeMessage({ workspace, alerts, clients: agency }))) sent += 1;
    } catch (error) {
      log.warn(`alerts: message ${message.id} was not sent, attempt ${message.attempt}`);
      errors.push(error);
    }
  }
  return sent;
}

async function email(
  { db, appUrl, product, now, log }: AlertDeps,
  mail: Mailer,
  message: AlertEmailToSend,
  words: AlertMessage,
): Promise<boolean> {
  const { to } = message;
  if (to.email === null) {
    await failAlerts(db, message.id, NOT_SENT.refused);
    return false;
  }
  const at = (path: string): string => new URL(path, appUrl).href;
  const home = `/w/${message.workspace.id}`;
  const projects = new Set(message.alerts.map(({ project }) => project?.id ?? null));
  const content = alertEmail({
    productName: product.name,
    ...words,
    items: words.items.map((item) => ({
      ...item,
      links: item.links.map(({ label, path }) => ({ label, url: at(path) })),
    })),
    insteadOfSlack: message.slackFailure && failureWords(message.slackFailure),
    listed: to.listed,
    inboxUrl: at(`${home}${INBOX_PATH}`),
    settingsUrl: at(alertSettingsPath(home, projects.size === 1 ? ([...projects][0] ?? null) : null)),
  });
  // However often it is tried, the reader gets it once.
  const outcome = await mail.send(
    { to: to.email, ...content, fromName: `${product.name} alerts`, mailbox: ALERTS_MAILBOX },
    `alert-message/${message.id}`,
  );
  const time = now();
  if (outcome.ok) {
    await noteAlertsSent(db, message, outcome.id, time);
    return true;
  }
  const said = refusalWords(outcome);
  if (outcome.reason === 'refused') {
    log.warn(`alerts: message ${message.id} was refused (${said})`);
    await failAlerts(db, message.id, NOT_SENT.refused);
    return false;
  }
  if (tried(message, DAY_MS, time))
    // The others that have waited as long met the same trouble.
    await failDueAlertEmails(db, NOT_SENT.gave_up, new Date(time.getTime() - DAY_MS));
  throw new Error(`the mail service did not take an alert's email (${said})`);
}

/** Whether a message has been tried for that long. */
const tried = ({ attempt, dueAt }: AlertMessageToSend, ms: number, now: Date): boolean =>
  attempt >= TRIES_AT_LEAST && now.getTime() - dueAt.getTime() >= ms;

async function post(
  { db, slack, appUrl, now, log }: AlertDeps,
  message: AlertPostToSend,
  words: AlertMessage,
): Promise<boolean> {
  const { channelId, tokenBox, lost } = message.to;
  const workspaceId = message.workspace.id;
  if (tokenBox === null) {
    await emailInstead(db, message.id, refusal(lost ?? 'not_connected'), now());
    return false;
  }
  const token = slack.open?.(tokenBox, workspaceId) ?? null;
  if (token === null) {
    await emailInstead(db, message.id, refusal('token_unreadable'), now());
    throw new Error('a Slack token could not be opened: TOKEN_ENCRYPTION_KEY must be the web app’s');
  }
  const { text, blocks } = slackContent(words, { appUrl: appUrl.replace(/\/$/, ''), workspace: workspaceId });
  const outcome = await slack.post(token, { channel: channelId, text, blocks });
  const time = now();
  if (outcome.ok) {
    await noteAlertsSent(db, message, outcome.ts, time);
    return true;
  }
  const said = refusal(outcome.error);
  log.warn(`alerts: Slack did not take message ${message.id} (${outcome.error})`);
  switch (outcome.kind) {
    case 'connection':
      // When it is not lost, somebody has connected Slack afresh meanwhile, and the message goes there next.
      await loseSlack(db, { workspaceId, tokenBox, messageId: message.id }, said, time);
      return false;
    case 'channel':
      await closeSlackChannel(db, { id: message.id, workspaceId, channelId }, said, time);
      return false;
    case 'later':
      if (tried(message, HOUR_MS, time)) await emailInstead(db, message.id, said, time);
      else {
        const wait = Math.max(outcome.waitMs ?? 0, MINUTE_MS);
        await postponeAlerts(db, message.id, new Date(time.getTime() + wait));
      }
      return false;
    case 'message':
      await emailInstead(db, message.id, said, time);
      throw new Error(`Slack did not take an alert as we wrote it (${outcome.error})`);
  }
}
