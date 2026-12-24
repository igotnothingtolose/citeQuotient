import type { EmailMessage, SendOutcome } from '@cq/emails/transport';

/*
 * The emails of client reports go out one after another through here, so that a mail service that is
 * busy, away or over its quota is left alone for a while instead of being asked again every few seconds.
 */

/** Sends one email once; the key keeps a second attempt from sending it twice. */
export type SendEmail = (message: EmailMessage, idempotencyKey: string) => Promise<SendOutcome>;

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

export interface Mailer {
  /** True while the service is left alone: nothing is worth claiming then. */
  resting(): boolean;
  readonly send: SendEmail;
}

/** How long a refusal says to leave the service alone; 0 when it was about that one email. */
export function restAfter(outcome: SendOutcome): number {
  if (outcome.ok || outcome.reason === 'refused') return 0;
  // Somebody has to change the key or the domain first.
  if (outcome.reason === 'setup') return 10 * MINUTE_MS;
  // The day's or the month's emails are used up: the day's come back at midnight UTC.
  if (outcome.code?.endsWith('_quota_exceeded')) return 30 * MINUTE_MS;
  // An email with the same key is still on its way: the others may go.
  if (outcome.status === 409) return 0;
  return Math.min(Math.max(outcome.waitMs ?? MINUTE_MS, SECOND_MS), 30 * MINUTE_MS);
}

export function mailer(send: SendEmail, now: () => Date): Mailer {
  let restUntil = 0;
  return {
    resting: () => now().getTime() < restUntil,
    async send(message, idempotencyKey) {
      const outcome = await send(message, idempotencyKey);
      restUntil = Math.max(restUntil, now().getTime() + restAfter(outcome));
      return outcome;
    },
  };
}

/** What a refusal was, for a log or for Sentry: never an address. */
export const refusalWords = (outcome: Extract<SendOutcome, { readonly ok: false }>): string =>
  outcome.status === null ? 'no answer' : `HTTP ${outcome.status}${outcome.code ? `, ${outcome.code}` : ''}`;
