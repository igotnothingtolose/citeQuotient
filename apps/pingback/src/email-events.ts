import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  DELIVERY_TAG,
  JOB_NAMES,
  JOB_RETENTION,
  JOB_RETRIES,
  QUEUE_PREFIX,
  type EmailEvent,
  type EmailEventKind,
  type QueueName,
} from '@cq/core';
import { Queue } from 'bullmq';
import { connectRedis, type StoreOptions } from './redis';

/*
 * What Resend tells us became of the reports we emailed (step 13; F6-11, F6-14): they arrived, were
 * opened, came back, or were called spam. Its webhooks are signed the way Svix signs them. A message is
 * believed only with a good signature, and what goes on to the worker holds our own id of the delivery,
 * never the address.
 */

/** How far a message's own time may lie from ours: an old message sent again is refused. */
export const SIGNED_WITHIN_MS = 5 * 60_000;

export interface SignatureHeaders {
  readonly id: string | undefined;
  readonly timestamp: string | undefined;
  readonly signature: string | undefined;
}

/** Whether Resend signed this body with our webhook's secret, just now. */
export function isSigned(secret: string, headers: SignatureHeaders, body: string, now: Date): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !signature || !timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() - Number(timestamp) * 1000) > SIGNED_WITHIN_MS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest();
  // There is more than one while a secret is being changed for another.
  return signature.split(' ').some((each) => {
    const [version, value] = each.split(',', 2);
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** An address on Resend's own list of those that bounced before is never written to: it came back too. */
const KINDS: Readonly<Record<string, EmailEventKind>> = {
  'email.delivered': 'delivered',
  'email.opened': 'opened',
  'email.bounced': 'bounced',
  'email.suppressed': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
};

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DETAIL_MAX = 300;

type Fields = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};
const words = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

/** Our tag on the email, whether Resend writes its tags as an object or as a list of names and values. */
function tagged(tags: unknown): string | null {
  const value = Array.isArray(tags)
    ? tags.map(fields).find((tag) => tag.name === DELIVERY_TAG)?.value
    : fields(tags)[DELIVERY_TAG];
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
}

/** What the receiving server said, or Resend for it, without the address it was said about. */
function detailOf(data: Fields): string | null {
  const bounce = fields(data.bounce);
  const said =
    words(Array.isArray(bounce.diagnosticCode) ? bounce.diagnosticCode[0] : bounce.diagnosticCode) ??
    words(bounce.message) ??
    words(fields(data.suppressed).message) ??
    words(fields(data.failed).reason);
  if (said === null) return null;
  return said
    .replace(/^smtp;\s*/i, '')
    .replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g, 'the address')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DETAIL_MAX);
}

/**
 * What a message says. `ignored` for one that is about no report of ours, such as an invite's, or about
 * something we do not count, such as a click; null for one that cannot be read.
 */
export function readEmailEvent(body: string, receivedAt: Date): EmailEvent | 'ignored' | null {
  let message: Fields;
  try {
    message = fields(JSON.parse(body));
  } catch {
    return null;
  }
  if (typeof message.type !== 'string') return null;
  const data = fields(message.data);
  const kind = Object.hasOwn(KINDS, message.type) ? KINDS[message.type] : undefined;
  const delivery = tagged(data.tags);
  if (kind === undefined || delivery === null) return 'ignored';
  const at = typeof message.created_at === 'string' ? Date.parse(message.created_at) : NaN;
  return {
    kind,
    delivery,
    at: (Number.isNaN(at) ? receivedAt : new Date(at)).toISOString(),
    detail: detailOf(data),
  };
}

/** Where they go: the worker's `report` queue. */
export interface EmailEventStore {
  /** Queues one job per message: Resend sends a message again until it is answered 200. */
  record(messageId: string, event: EmailEvent): Promise<{ readonly duplicate: boolean }>;
  close(): Promise<void>;
}

export const EMAIL_EVENT_QUEUE: QueueName = 'report';

export const emailEventJobId = (messageId: string): string => `resend-${messageId}`;

/** Connects to Redis and opens the `report` queue. */
export async function openEmailEventStore(options: StoreOptions): Promise<EmailEventStore> {
  const connection = await connectRedis(options);
  const queue = new Queue<EmailEvent>(EMAIL_EVENT_QUEUE, {
    connection,
    prefix: options.prefix ?? QUEUE_PREFIX,
  });
  return {
    async record(messageId, event) {
      const jobId = emailEventJobId(messageId);
      if (await queue.getJob(jobId)) return { duplicate: true };
      await queue.add(JOB_NAMES.emailEvent, event, { jobId, ...JOB_RETRIES, ...JOB_RETENTION });
      return { duplicate: false };
    },
    async close() {
      await queue.close();
      await connection.quit();
    },
  };
}
