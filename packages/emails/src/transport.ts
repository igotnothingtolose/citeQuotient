import { oneLine } from './html';

/*
 * How the product sends its own emails (SP-29; decision S03-19): through Resend's API once a key and a
 * sender are set, and locally into the Supabase stack's mailbox (Mailpit), so everything can be followed
 * with no account anywhere and nothing leaves the machine. The web app sends invites with it and the
 * worker client reports. Nothing here logs: an address or a link in a log would be a leak.
 */

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  /** Another name for the sender, at the same address of ours: an agency's reports carry its own (F6-10). */
  readonly fromName?: string;
  /** Another mailbox at our sending domain, such as `reports`. */
  readonly mailbox?: string;
  readonly replyTo?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
  readonly attachments?: readonly { readonly filename: string; readonly content: Uint8Array }[];
  /** Resend gives these back with every event about the email: letters, digits, `_` and `-` only. */
  readonly tags?: Readonly<Record<string, string>>;
}

export type EmailTransport =
  | { readonly kind: 'resend'; readonly apiKey: string; readonly from: string }
  | { readonly kind: 'mailpit'; readonly url: string; readonly from: string };

/** What came of one attempt. */
export type SendOutcome =
  | {
      readonly ok: true;
      /** The service's id of the email; null when it only says that it already had it. */
      readonly id: string | null;
    }
  | {
      readonly ok: false;
      /**
       * `later`: the service is busy, away or over its quota, so the same email may go through later.
       * `refused`: this email will never go as it is. `setup`: the key or the sending domain is not
       * accepted, so no email will go until somebody changes that.
       */
      readonly reason: 'later' | 'refused' | 'setup';
      /** The HTTP status, or null without an answer. */
      readonly status: number | null;
      /** The service's own name for it, such as `daily_quota_exceeded`. */
      readonly code: string | null;
      /** How long the service asked to be left alone. */
      readonly waitMs: number | null;
    };

/** The environment, or a test's stand-in for it. */
export type EmailEnv = Readonly<Record<string, string | undefined>>;

const RESEND_URL = 'https://api.resend.com/emails';
/** The local Supabase stack's Mailpit (packages/db/supabase/config.toml, [local_smtp]). */
const LOCAL_MAILBOX = 'http://127.0.0.1:24324';
/** Enough for a report with its PDF attached. */
const TIMEOUT_MS = 30_000;
/** Resend refuses a request that does not say what sends it. */
const USER_AGENT = 'cq-mailer/1.0';

export const isLocalEnv = (env: EmailEnv): boolean =>
  ['development', 'test'].includes(
    env.APP_ENV?.trim() || (env.NODE_ENV === 'production' ? 'production' : 'development'),
  );

/** How a service sends email, or null when it cannot (no Resend settings outside local work). */
export function transportOf(env: EmailEnv, localFrom: string): EmailTransport | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.EMAIL_FROM?.trim();
  if (apiKey && from) return { kind: 'resend', apiKey, from };
  return isLocalEnv(env) ? { kind: 'mailpit', url: LOCAL_MAILBOX, from: from || localFrom } : null;
}

export interface Mailbox {
  readonly name?: string;
  readonly address: string;
}

/** The mailbox client reports come from, at our sending domain (S13-21). */
export const REPORTS_MAILBOX = 'reports';
/** The mailbox alerts come from, there too (step 14). */
export const ALERTS_MAILBOX = 'alerts';
/** The mailbox of the emails about a plan (step 15). */
export const BILLING_MAILBOX = 'billing';

/** "Name <address>" or a bare address, as EMAIL_FROM holds it. */
export function parseMailbox(value: string): Mailbox {
  const match = /^\s*(.*?)\s*<([^<>\s]+)>\s*$/.exec(value);
  if (!match) return { address: value.trim() };
  const name = match[1]!.replace(/^"(.*)"$/, '$1').trim();
  return name ? { name, address: match[2]! } : { address: match[2]! };
}

/** The sender an email shows: ours, unless it names another one or another mailbox of our domain. */
export function senderOf(from: string, message: Pick<EmailMessage, 'fromName' | 'mailbox'>): Mailbox {
  const ours = parseMailbox(from);
  const name = message.fromName === undefined ? ours.name : oneLine(message.fromName);
  const address =
    message.mailbox === undefined ? ours.address : `${message.mailbox}@${ours.address.split('@').at(-1)}`;
  return name ? { name, address } : { address };
}

/** A sender as an email header writes it. A name typed by people is quoted, so a comma in it splits nothing. */
export const formatMailbox = ({ name, address }: Mailbox): string =>
  name
    ? /^[\w .-]+$/.test(name)
      ? `${name} <${address}>`
      : `"${name.replace(/[<>]/g, ' ').replace(/["\\]/g, '\\$&')}" <${address}>`
    : address;

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

function requestFor(transport: EmailTransport, message: EmailMessage, idempotencyKey?: string): Request {
  const { to, subject, html, text, replyTo, headers, attachments, tags } = message;
  const from = senderOf(transport.from, message);
  if (transport.kind === 'resend')
    return new Request(RESEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${transport.apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify({
        // EMAIL_FROM stands as it was entered unless the email names a sender of its own.
        from:
          message.fromName === undefined && message.mailbox === undefined
            ? transport.from
            : formatMailbox(from),
        to: [to],
        subject,
        html,
        text,
        ...(replyTo ? { reply_to: replyTo } : {}),
        ...(headers ? { headers } : {}),
        ...(attachments
          ? {
              attachments: attachments.map(({ filename, content }) => ({
                filename,
                content: base64(content),
              })),
            }
          : {}),
        ...(tags ? { tags: Object.entries(tags).map(([name, value]) => ({ name, value })) } : {}),
      }),
    });
  return new Request(`${transport.url}/api/v1/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      From: { Email: from.address, ...(from.name ? { Name: from.name } : {}) },
      To: [{ Email: to }],
      Subject: subject,
      HTML: html,
      Text: text,
      ...(replyTo ? { ReplyTo: [{ Email: replyTo }] } : {}),
      ...(headers ? { Headers: headers } : {}),
      ...(attachments
        ? {
            Attachments: attachments.map(({ filename, content }) => ({
              Filename: filename,
              Content: base64(content),
            })),
          }
        : {}),
    }),
  });
}

/** Seconds, as `Retry-After` gives them. */
function waitOf(response: Response): number | null {
  const seconds = Number(response.headers.get('retry-after') ?? NaN);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

const readJson = async (response: Response): Promise<Record<string, unknown>> => {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
};

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** Sends one email once. Never throws: what went wrong is in the outcome, and trying again is the caller's. */
export async function sendThrough(
  transport: EmailTransport,
  message: EmailMessage,
  options: { readonly idempotencyKey?: string; readonly fetch?: typeof fetch } = {},
): Promise<SendOutcome> {
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(requestFor(transport, message, options.idempotencyKey), {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // It may have arrived all the same: the idempotency key keeps a second attempt from sending twice.
    return { ok: false, reason: 'later', status: null, code: null, waitMs: null };
  }
  const body = await readJson(response);
  if (response.ok) return { ok: true, id: text(body.id) ?? text(body.ID) };

  const { status } = response;
  const code = text(body.name);
  // An email with this key has been taken already, worded a little differently: it is on its way.
  if (status === 409 && code === 'invalid_idempotent_request') return { ok: true, id: null };
  return {
    ok: false,
    reason:
      status === 401 || status === 403
        ? 'setup'
        : status === 408 || status === 409 || status === 429 || status >= 500
          ? 'later'
          : 'refused',
    status,
    code,
    waitMs: waitOf(response),
  };
}
