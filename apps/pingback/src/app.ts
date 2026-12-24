import { testRouteAllowed, tokensMatch, type EnvFor, type TestErrorResult } from '@cq/config';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isSigned, readEmailEvent, type EmailEventStore } from './email-events';
import type { PingbackStore } from './pingbacks';

export interface AppDeps {
  readonly env: EnvFor<'pingback'>;
  /** Sends one test error to Sentry. Injected, so tests need no Sentry. */
  readonly sendTestError: () => Promise<TestErrorResult>;
  /** Reports an unexpected error. */
  readonly reportError: (error: unknown) => void;
  /** The `collect` queue. Absent only when REDIS_URL is unset, which config allows in local development. */
  readonly pingbacks?: PingbackStore;
  /** The `report` queue, for what became of the report emails (step 13). Absent like the other. */
  readonly emailEvents?: EmailEventStore;
  /** Writes one log line; defaults to console.info. */
  readonly log?: (line: string) => void;
  /** The clock; tests fix it. */
  readonly now?: () => Date;
  /** How long a call may wait for the queue before it is answered 503. */
  readonly queueTimeoutMs?: number;
}

const NO_STORE = { 'cache-control': 'no-store' };

/** DataForSEO task ids are UUID-like. This also lets through the fake ids of the staging check, and nothing that could upset a queue key. */
const TASK_ID = /^[A-Za-z0-9-]{1,64}$/;

/** DataForSEO caps a tag at 255 characters. */
export const MAX_TAG_LENGTH = 255;

/** Half of DataForSEO's 10 seconds: a pingback is always answered in time, even when Redis hangs. */
export const QUEUE_TIMEOUT_MS = 5_000;

/** The most pingbacks one /debug/pingbacks call returns: a timing run has 300, plus repeats. */
export const PINGBACK_LIST_LIMIT = 2_000;

/** Far more than a message about one email holds: Resend sends no copy of the email itself. */
export const MAX_EVENT_BYTES = 64 * 1024;

/** The ids of Resend's messages, such as `msg_2ZQ…`; nothing else gets into a queue key. */
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,100}$/;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the queue did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The pingback service's routes: the health check, the Sentry test route, the route DataForSEO
 * calls when a task finishes (step 02, hardened in step 04), a read-only list of received pingbacks for
 * the step 02 timing test, and the route Resend calls about the report emails (step 13).
 */
export function createApp(deps: AppDeps): Hono {
  const { env, sendTestError, reportError, pingbacks, emailEvents } = deps;
  const log = deps.log ?? ((line: string) => console.info(line));
  const now = deps.now ?? (() => new Date());
  const queueTimeoutMs = deps.queueTimeoutMs ?? QUEUE_TIMEOUT_MS;
  const app = new Hono();

  // Liveness for Railway's health check and the uptime monitor; reveals nothing about configuration.
  app.get('/health', (c) => c.json({ status: 'ok', service: 'pingback' }, 200, NO_STORE));

  // Answers 404, as if it did not exist, unless TEST_ROUTES_TOKEN is set and sent in x-test-token.
  app.post('/debug/sentry-test', async (c) => {
    if (!testRouteAllowed(env, c.req.header('x-test-token'))) return c.text('Not Found', 404);
    return c.json(await sendTestError(), 200, NO_STORE);
  });

  /**
   * DataForSEO calls this with GET when a task finishes. Its pingback URL is
   * `/dataforseo/pingback?token=<PINGBACK_SECRET>&id=$id&tag=$tag`, and DataForSEO fills in $id and
   * $tag. The token sits in the query string, which Sentry never records (S01-12), not in the
   * path, which it would. Every outcome is logged as one JSON line, without the token.
   */
  app.get('/dataforseo/pingback', async (c) => {
    const receivedAt = now().toISOString();

    if (!tokensMatch(c.req.query('token'), env.PINGBACK_SECRET)) {
      log(
        JSON.stringify({ event: 'dataforseo_pingback_rejected', reason: 'token', received_at: receivedAt }),
      );
      return c.text('Unauthorized', 401, NO_STORE);
    }

    const taskId = c.req.query('id') ?? '';
    const tag = c.req.query('tag') ?? '';
    if (!TASK_ID.test(taskId) || tag.length > MAX_TAG_LENGTH) {
      log(
        JSON.stringify({
          event: 'dataforseo_pingback_rejected',
          reason: 'task id or tag',
          received_at: receivedAt,
        }),
      );
      return c.text('Bad Request', 400, NO_STORE);
    }

    try {
      if (!pingbacks) throw new Error('pingback received, but REDIS_URL is not set, so it cannot be queued');
      const { duplicate } = await withTimeout(pingbacks.record({ taskId, tag, receivedAt }), queueTimeoutMs);
      log(
        JSON.stringify({
          event: 'dataforseo_pingback',
          task_id: taskId,
          tag,
          received_at: receivedAt,
          duplicate,
        }),
      );
      return c.text('OK', 200, NO_STORE);
    } catch (error) {
      // A non-200 answer makes DataForSEO record the failed pingback, so the task can be recovered.
      reportError(error);
      log(JSON.stringify({ event: 'dataforseo_pingback_failed', task_id: taskId, received_at: receivedAt }));
      return c.text('Service Unavailable', 503, NO_STORE);
    }
  });

  /**
   * The pingbacks received since `since` (ISO 8601), for the step 02 timing test run from a
   * laptop, which cannot reach Railway's private Redis. Off, answering 404 like the Sentry test
   * route, unless TEST_ROUTES_TOKEN is set and sent in x-test-token. Returns task ids, tags and
   * times only: nothing from the answers.
   */
  app.get('/debug/pingbacks', async (c) => {
    if (!testRouteAllowed(env, c.req.header('x-test-token'))) return c.text('Not Found', 404);
    const since = c.req.query('since');
    const sinceMs = since === undefined ? 0 : Date.parse(since);
    if (Number.isNaN(sinceMs)) return c.text('Bad Request: since must be an ISO 8601 time', 400, NO_STORE);
    if (!pingbacks) return c.text('Service Unavailable: REDIS_URL is not set', 503, NO_STORE);

    const received = await pingbacks.list(new Date(sinceMs), PINGBACK_LIST_LIMIT);
    return c.json(
      {
        pingbacks: received.map((pingback) => ({
          task_id: pingback.taskId,
          tag: pingback.tag,
          received_at: pingback.receivedAt,
        })),
      },
      200,
      NO_STORE,
    );
  });

  /**
   * Resend calls this when a report's email is delivered, opened, sent back or called spam (step 13;
   * F6-11, F6-14). It answers 404 until the webhook's signing secret is set. An answer other than 200
   * makes Resend send the message again, for some hours. No address is ever logged.
   */
  app.post(
    '/resend/events',
    bodyLimit({ maxSize: MAX_EVENT_BYTES, onError: (c) => c.text('Payload Too Large', 413, NO_STORE) }),
    async (c) => {
      const secret = env.RESEND_WEBHOOK_SECRET;
      if (!secret) return c.text('Not Found', 404);
      const received = now();
      const receivedAt = received.toISOString();
      const refused = (reason: string) =>
        log(JSON.stringify({ event: 'resend_event_rejected', reason, received_at: receivedAt }));

      const id = c.req.header('svix-id');
      const body = await c.req.text();
      const headers = {
        id,
        timestamp: c.req.header('svix-timestamp'),
        signature: c.req.header('svix-signature'),
      };
      if (!id || !isSigned(secret, headers, body, received)) {
        refused('signature');
        return c.text('Unauthorized', 401, NO_STORE);
      }
      const event = MESSAGE_ID.test(id) ? readEmailEvent(body, received) : null;
      if (event === null) {
        refused('message');
        return c.text('Bad Request', 400, NO_STORE);
      }
      if (event === 'ignored') return c.text('OK', 200, NO_STORE);

      const about = { kind: event.kind, delivery: event.delivery, received_at: receivedAt };
      try {
        if (!emailEvents) throw new Error('an email event came in, but REDIS_URL is not set to queue it');
        const { duplicate } = await withTimeout(emailEvents.record(id, event), queueTimeoutMs);
        log(JSON.stringify({ event: 'resend_event', ...about, duplicate }));
        return c.text('OK', 200, NO_STORE);
      } catch (error) {
        reportError(error);
        log(JSON.stringify({ event: 'resend_event_failed', ...about }));
        return c.text('Service Unavailable', 503, NO_STORE);
      }
    },
  );

  app.notFound((c) => c.text('Not Found', 404));
  app.onError((error, c) => {
    reportError(error);
    return c.text('Internal Server Error', 500);
  });

  return app;
}
