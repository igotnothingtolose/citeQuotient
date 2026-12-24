import {
  isLocalEnv,
  REPORTS_MAILBOX,
  senderOf,
  sendThrough,
  transportOf,
  type EmailEnv,
  type EmailTransport,
} from '@cq/emails/transport';
import { PRODUCT } from '@cq/ui';

/**
 * Sends the web app's own emails: invites (SP-06, SP-29; decision S03-19). Supabase Auth sends the
 * sign-in emails itself, through the SMTP settings in docs/runbooks/auth.md.
 *
 * - With RESEND_API_KEY and EMAIL_FROM set, through Resend's API, from our sending domain; links in
 *   them point at APP_URL.
 * - Locally (APP_ENV development or test) without them, into the local Supabase stack's mailbox
 *   (Mailpit, http://127.0.0.1:24324), so invites can be followed end to end with no account
 *   anywhere and nothing leaves the machine.
 * - Anywhere else without them, nothing is sent and the caller says so.
 */

export { parseMailbox, type EmailEnv, type EmailTransport } from '@cq/emails/transport';

export interface OutgoingEmail {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

export type SendResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'not_configured' | 'failed' };

/** How this server sends email, or null when it cannot (no Resend settings outside local work). */
export const emailTransport = (env: EmailEnv = process.env): EmailTransport | null =>
  transportOf(env, `${PRODUCT.name} <invites@localhost>`);

/** The address client reports come from, which the worker sends (step 13); null where no email can go. */
export function reportsAddress(env: EmailEnv = process.env): string | null {
  const transport = emailTransport(env);
  return transport && senderOf(transport.from, { mailbox: REPORTS_MAILBOX }).address;
}

/**
 * Where the links in the app's emails point. Deployed, only APP_URL: an address taken from the
 * request's Host header could be forged, and the email would then carry an invite link to another
 * site from our own domain. Locally, the address the app was opened at. Null when neither applies.
 */
export function emailLinkOrigin(requestOrigin: string, env: EmailEnv = process.env): string | null {
  const configured = env.APP_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      return null;
    }
  }
  return isLocalEnv(env) ? requestOrigin : null;
}

/** Whether this server can send emails that carry links: a way to send them, and where links point. */
export function linkEmailsReady(env: EmailEnv = process.env): boolean {
  return emailTransport(env) !== null && emailLinkOrigin('http://localhost', env) !== null;
}

/**
 * Sends one email. Never throws: a failure is logged without the address or the content (the
 * content holds the invite link) and reported to the caller, which tells the person.
 */
export async function sendEmail(
  email: OutgoingEmail,
  options: { readonly idempotencyKey?: string; readonly env?: EmailEnv } = {},
): Promise<SendResult> {
  const transport = emailTransport(options.env);
  if (!transport) {
    console.error('Email is not set up: RESEND_API_KEY or EMAIL_FROM is missing.');
    return { ok: false, reason: 'not_configured' };
  }
  const sent = await sendThrough(transport, email, { idempotencyKey: options.idempotencyKey });
  if (sent.ok) return { ok: true };
  console.error(
    `Sending an email through ${transport.kind} failed${
      sent.status === null ? ': no answer' : ` with HTTP ${sent.status}`
    }.`,
  );
  return { ok: false, reason: 'failed' };
}
