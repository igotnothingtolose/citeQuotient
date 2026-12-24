import type { SlackLost } from '@cq/core';
import { describe, expect, it, vi } from 'vitest';
import { createApp, MAX_EVENT_BYTES, type AppDeps } from '../src/app';
import type { SlackEventStore } from '../src/slack-events';
import { SIGNING_SECRET, slackMessage, slackSignature, TEAM } from './slack';

// POST /slack/events (step 14; section 4.7, SP-30).

const AT = new Date('2025-12-01T03:31:09.000Z');
const UNINSTALLED = slackMessage({ type: 'app_uninstalled' });

class FakeEventStore implements SlackEventStore {
  readonly queued = new Map<string, SlackLost>();
  failWith: Error | undefined;
  hang = false;

  record(eventId: string, lost: SlackLost): Promise<{ readonly duplicate: boolean }> {
    if (this.hang) return new Promise(() => undefined);
    if (this.failWith) return Promise.reject(this.failWith);
    const duplicate = this.queued.has(eventId);
    if (!duplicate) this.queued.set(eventId, lost);
    return Promise.resolve({ duplicate });
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function setup(options: { env?: AppDeps['env']; store?: FakeEventStore | null } = {}) {
  const store = options.store === null ? undefined : (options.store ?? new FakeEventStore());
  const lines: string[] = [];
  const reportError = vi.fn();
  const app = createApp({
    env: options.env ?? { APP_ENV: 'test', SLACK_SIGNING_SECRET: SIGNING_SECRET },
    sendTestError: () => Promise.resolve({ eventId: 'unused', delivered: true }),
    reportError,
    slackEvents: store,
    log: (line) => lines.push(line),
    now: () => AT,
    queueTimeoutMs: 50,
  });
  const call = (body: string, { secret = SIGNING_SECRET, at = AT.getTime() / 1000 } = {}) =>
    app.request('/slack/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': String(at),
        'x-slack-signature': slackSignature(secret, at, body),
      },
      body,
    });
  return { app, call, store, lines, reportError };
}

describe('POST /slack/events', () => {
  it('queues that a workspace removed our app, once a message', async () => {
    const { call, store, lines } = setup();
    const response = await call(UNINSTALLED);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await call(UNINSTALLED)).status).toBe(200);
    expect([...store!.queued]).toEqual([
      ['Ev0UNINSTALL', { team: TEAM, reason: 'app_uninstalled', at: '2025-12-01T03:31:07.000Z' }],
    ]);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(
      [false, true].map((duplicate) => ({
        event: 'slack_event',
        reason: 'app_uninstalled',
        team: TEAM,
        received_at: AT.toISOString(),
        duplicate,
      })),
    );
  });

  it('gives Slack its word back when a founder enters the address', async () => {
    const { call, store } = setup();
    const response = await call(JSON.stringify({ type: 'url_verification', challenge: 'a-word-of-slacks' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await response.text()).toBe('a-word-of-slacks');
    expect(store!.queued.size).toBe(0);
  });

  it('answers 401 and queues nothing for a message that Slack did not sign, or signed long ago', async () => {
    const { app, call, store, lines } = setup();
    expect((await call(UNINSTALLED, { secret: 'f'.repeat(32) })).status).toBe(401);
    expect((await call(UNINSTALLED, { at: AT.getTime() / 1000 - 301 })).status).toBe(401);
    expect((await app.request('/slack/events', { method: 'POST', body: UNINSTALLED })).status).toBe(401);
    // Not even the word it would want back.
    const challenge = JSON.stringify({ type: 'url_verification', challenge: 'a-word' });
    expect((await call(challenge, { secret: 'f'.repeat(32) })).status).toBe(401);
    expect(store!.queued.size).toBe(0);
    expect(lines).toHaveLength(4);
    expect(lines.join('\n')).not.toMatch(/v0=|a-word|T0NORTH/);
  });

  it('does not exist until its secret is set', async () => {
    const { call, store } = setup({ env: { APP_ENV: 'test' } });
    expect((await call(UNINSTALLED)).status).toBe(404);
    expect(store!.queued.size).toBe(0);
  });

  it('thanks Slack for what is not about our access, and leaves it', async () => {
    const { call, store, lines } = setup();
    expect((await call(slackMessage({ type: 'message', text: 'a client’s own words' }))).status).toBe(200);
    expect(store!.queued.size).toBe(0);
    expect(lines).toEqual([]);
  });

  it('answers 400 to a signed message it cannot read, and 413 to one far too long', async () => {
    const { call, store } = setup();
    expect((await call('not json')).status).toBe(400);
    expect((await call(`"${'x'.repeat(MAX_EVENT_BYTES)}"`)).status).toBe(413);
    expect(store!.queued.size).toBe(0);
  });

  it('answers 503 when the queue fails, hangs or is not there, so Slack sends it again', async () => {
    const failing = new FakeEventStore();
    failing.failWith = new Error('redis down');
    const hanging = new FakeEventStore();
    hanging.hang = true;
    for (const store of [failing, hanging, null]) {
      const { call, reportError, lines } = setup({ store });
      expect((await call(UNINSTALLED)).status).toBe(503);
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(lines.join('')).toContain('slack_event_failed');
    }
  });
});
