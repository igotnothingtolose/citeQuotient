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

export interface OutgoingEmail {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

export type EmailTransport =
  | { readonly kind: 'resend'; readonly apiKey: string; readonly from: string }
  | { readonly kind: 'mailpit'; readonly url: string; readonly from: string };

export type SendResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'not_configured' | 'failed' };

/** The environment, or a test's stand-in for it. */
export type EmailEnv = Readonly<Record<string, string | undefined>>;

const RESEND_URL = 'https://api.resend.com/emails';
/** The local Supabase stack's Mailpit (packages/db/supabase/config.toml, [local_smtp]). */
const LOCAL_MAILBOX = 'http://127.0.0.1:24324';
const TIMEOUT_MS = 10_000;

function appEnvOf(env: EmailEnv): string {
  return env.APP_ENV?.trim() || (env.NODE_ENV === 'production' ? 'production' : 'development');
}

const isLocal = (env: EmailEnv): boolean => ['development', 'test'].includes(appEnvOf(env));

/** How this server sends email, or null when it cannot (no Resend settings outside local work). */
export function emailTransport(env: EmailEnv = process.env): EmailTransport | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.EMAIL_FROM?.trim();
  if (apiKey && from) return { kind: 'resend', apiKey, from };
  if (isLocal(env)) {
    return { kind: 'mailpit', url: LOCAL_MAILBOX, from: from || `${PRODUCT.name} <invites@localhost>` };
  }
  return null;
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
  return isLocal(env) ? requestOrigin : null;
}

/** Whether this server can send emails that carry links: a way to send them, and where links point. */
export function linkEmailsReady(env: EmailEnv = process.env): boolean {
  return emailTransport(env) !== null && emailLinkOrigin('http://localhost', env) !== null;
}

/** "Name <address>" or a bare address, as EMAIL_FROM holds it. */
export function parseMailbox(value: string): { readonly name?: string; readonly address: string } {
  const match = /^\s*(.*?)\s*<([^<>\s]+)>\s*$/.exec(value);
  if (!match) return { address: value.trim() };
  const name = match[1]!.replace(/^"(.*)"$/, '$1').trim();
  return name ? { name, address: match[2]! } : { address: match[2]! };
}

function requestFor(transport: EmailTransport, email: OutgoingEmail, idempotencyKey?: string): Request {
  if (transport.kind === 'resend') {
    return new Request(RESEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${transport.apiKey}`,
        'Content-Type': 'application/json',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: transport.from,
        to: [email.to],
        subject: email.subject,
        html: email.html,
        text: email.text,
      }),
    });
  }
  const from = parseMailbox(transport.from);
  return new Request(`${transport.url}/api/v1/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      From: { Email: from.address, ...(from.name ? { Name: from.name } : {}) },
      To: [{ Email: email.to }],
      Subject: email.subject,
      HTML: email.html,
      Text: email.text,
    }),
  });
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
  try {
    const response = await fetch(requestFor(transport, email, options.idempotencyKey), {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return { ok: true };
    console.error(`Sending an email through ${transport.kind} failed with HTTP ${response.status}.`);
  } catch (error) {
    console.error(
      `Sending an email through ${transport.kind} failed:`,
      error instanceof Error ? error.name : 'unknown error',
    );
  }
  return { ok: false, reason: 'failed' };
}
