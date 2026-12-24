import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  JOB_NAMES,
  JOB_RETENTION,
  JOB_RETRIES,
  QUEUE_PREFIX,
  SLACK_LOST_REASONS,
  type QueueName,
  type SlackLost,
  type SlackLostReason,
} from '@cq/core';
import { Queue } from 'bullmq';
import { connectRedis, type StoreOptions } from './redis';

/*
 * What Slack tells us about our app (step 14, section 4.7): a workspace removed it, or took its token back.
 * Alerts go by email from then on, and the agency is told. Slack signs every message with the app's
 * signing secret; one with a bad signature, or one sent again later by somebody else, is refused.
 */

/** Slack's own advice: a message whose time lies further from ours was recorded and sent again. */
export const SIGNED_WITHIN_MS = 5 * 60_000;

export interface SlackSignature {
  readonly timestamp: string | undefined;
  readonly signature: string | undefined;
}

/** Whether Slack signed this body with our app's secret, just now. */
export function isFromSlack(secret: string, headers: SlackSignature, body: string, now: Date): boolean {
  const { timestamp, signature } = headers;
  if (!signature || !timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() - Number(timestamp) * 1000) > SIGNED_WITHIN_MS) return false;
  const expected = Buffer.from(
    `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex')}`,
  );
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type Fields = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};

/** Slack's ids of workspaces and of messages: capital letters and digits. */
const TEAM_ID = /^[A-Z0-9]{2,32}$/;
const EVENT_ID = /^[A-Za-z0-9]{1,64}$/;
const CHALLENGE = /^[\x21-\x7e]{1,500}$/;

const isLost = (type: unknown): type is SlackLostReason =>
  (SLACK_LOST_REASONS as readonly unknown[]).includes(type);

/** Whether a message about revoked tokens names a bot's: the only kind of ours. */
const namesBot = (event: Fields): boolean => {
  const { bot } = fields(event.tokens);
  return Array.isArray(bot) && bot.length > 0;
};

/**
 * What a message says: the word Slack wants back to know the address is ours, or that a workspace took
 * our access back. `ignored` for anything else; null for one that cannot be read.
 */
export function readSlackEvent(
  body: string,
  receivedAt: Date,
): { readonly challenge: string } | { readonly id: string; readonly lost: SlackLost } | 'ignored' | null {
  let message: Fields;
  try {
    message = fields(JSON.parse(body));
  } catch {
    return null;
  }
  const { type, challenge, team_id: team, event_id: id, event_time: time } = message;
  if (type === 'url_verification')
    return typeof challenge === 'string' && CHALLENGE.test(challenge) ? { challenge } : null;
  if (typeof type !== 'string') return null;
  const event = fields(message.event);
  if (type !== 'event_callback' || !isLost(event.type)) return 'ignored';
  if (event.type === 'tokens_revoked' && !namesBot(event)) return 'ignored';
  if (typeof team !== 'string' || !TEAM_ID.test(team) || typeof id !== 'string' || !EVENT_ID.test(id))
    return null;
  const at = typeof time === 'number' && time > 0 && time < 1e11 ? new Date(time * 1000) : receivedAt;
  return { id, lost: { team, reason: event.type, at: at.toISOString() } };
}

/** Where they go: the worker's `alert` queue. */
export interface SlackEventStore {
  /** Queues one job per message: Slack sends a message again until it is answered 200. */
  record(eventId: string, lost: SlackLost): Promise<{ readonly duplicate: boolean }>;
  close(): Promise<void>;
}

export const SLACK_EVENT_QUEUE: QueueName = 'alert';

export const slackEventJobId = (eventId: string): string => `slack-${eventId}`;

/** Connects to Redis and opens the `alert` queue. */
export async function openSlackEventStore(options: StoreOptions): Promise<SlackEventStore> {
  const connection = await connectRedis(options);
  const queue = new Queue<SlackLost>(SLACK_EVENT_QUEUE, {
    connection,
    prefix: options.prefix ?? QUEUE_PREFIX,
  });
  return {
    async record(eventId, lost) {
      const jobId = slackEventJobId(eventId);
      if (await queue.getJob(jobId)) return { duplicate: true };
      await queue.add(JOB_NAMES.slackEvent, lost, { jobId, ...JOB_RETRIES, ...JOB_RETENTION });
      return { duplicate: false };
    },
    async close() {
      await queue.close();
      await connection.quit();
    },
  };
}
