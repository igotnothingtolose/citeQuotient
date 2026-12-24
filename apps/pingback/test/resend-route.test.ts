import type { EmailEvent } from '@cq/core';
import { describe, expect, it, vi } from 'vitest';
import { createApp, MAX_EVENT_BYTES, type AppDeps } from '../src/app';
import type { EmailEventStore } from '../src/email-events';
import { ADDRESS, DELIVERY, resendMessage, signatureOf, WEBHOOK_SECRET } from './resend';

// POST /resend/events (step 13; F6-11, F6-14).

const AT = new Date('2026-12-01T03:31:09.000Z');

class FakeEventStore implements EmailEventStore {
  readonly queued = new Map<string, EmailEvent>();
  failWith: Error | undefined;
  hang = false;

  record(messageId: string, event: EmailEvent): Promise<{ readonly duplicate: boolean }> {
    if (this.hang) return new Promise(() => undefined);
    if (this.failWith) return Promise.reject(this.failWith);
    const duplicate = this.queued.has(messageId);
    if (!duplicate) this.queued.set(messageId, event);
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
    env: options.env ?? { APP_ENV: 'test', RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET },
    sendTestError: () => Promise.resolve({ eventId: 'unused', delivered: true }),
    reportError,
    emailEvents: store,
    log: (line) => lines.push(line),
    now: () => AT,
    queueTimeoutMs: 50,
  });
  const call = (body: string, { id = 'msg_1', secret = WEBHOOK_SECRET, headers = {} } = {}) =>
    app.request('/resend/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'svix-id': id,
        'svix-timestamp': String(AT.getTime() / 1000),
        'svix-signature': signatureOf(secret, id, AT.getTime() / 1000, body),
        ...headers,
      },
      body,
    });
  return { app, call, store, lines, reportError };
}

describe('POST /resend/events', () => {
  it('queues what became of a report’s email, once a message', async () => {
    const { call, store, lines } = setup();
    const body = resendMessage('email.opened');
    const response = await call(body);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await call(body)).status).toBe(200);
    expect([...store!.queued]).toEqual([
      ['msg_1', { kind: 'opened', delivery: DELIVERY, at: '2026-12-01T03:31:07.250Z', detail: null }],
    ]);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(
      [false, true].map((duplicate) => ({
        event: 'resend_event',
        kind: 'opened',
        delivery: DELIVERY,
        received_at: AT.toISOString(),
        duplicate,
      })),
    );
  });

  it('writes no address, and nothing of the signature, to the log', async () => {
    const { call, lines } = setup();
    await call(resendMessage('email.bounced', { bounce: { message: `${ADDRESS} is unknown` } }));
    await call(resendMessage('email.bounced'), { secret: `whsec_${Buffer.alloc(24, 1).toString('base64')}` });
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).not.toMatch(/@|v1,|whsec_/);
  });

  it('answers 401 and queues nothing for a message it did not sign, or that nobody signed', async () => {
    const { app, call, store, lines } = setup();
    const body = resendMessage('email.bounced');
    expect((await call(body, { secret: `whsec_${Buffer.alloc(24, 1).toString('base64')}` })).status).toBe(
      401,
    );
    expect((await app.request('/resend/events', { method: 'POST', body })).status).toBe(401);
    expect(
      (await call(body, { headers: { 'svix-timestamp': String(AT.getTime() / 1000 - 301) } })).status,
    ).toBe(401);
    expect(store!.queued.size).toBe(0);
    expect(lines.every((line) => line.includes('resend_event_rejected'))).toBe(true);
  });

  it('does not exist until its secret is set', async () => {
    const { call, store } = setup({ env: { APP_ENV: 'test' } });
    expect((await call(resendMessage('email.opened'))).status).toBe(404);
    expect(store!.queued.size).toBe(0);
  });

  it('thanks Resend for what is not about a report, and leaves it', async () => {
    const { call, store } = setup();
    expect((await call(resendMessage('email.delivered', {}, {}))).status).toBe(200);
    expect((await call(resendMessage('email.clicked'))).status).toBe(200);
    expect(store!.queued.size).toBe(0);
  });

  it('answers 400 to a signed message it cannot read, and 413 to one far too long', async () => {
    const { call, store } = setup();
    expect((await call('not json')).status).toBe(400);
    expect((await call(resendMessage('email.opened'), { id: 'msg:1' })).status).toBe(400);
    expect((await call(`"${'x'.repeat(MAX_EVENT_BYTES)}"`)).status).toBe(413);
    expect(store!.queued.size).toBe(0);
  });

  it('answers 503 when the queue fails, hangs or is not there, so Resend sends it again', async () => {
    const failing = new FakeEventStore();
    failing.failWith = new Error('redis down');
    const hanging = new FakeEventStore();
    hanging.hang = true;
    for (const store of [failing, hanging, null]) {
      const { call, reportError, lines } = setup({ store });
      expect((await call(resendMessage('email.bounced'))).status).toBe(503);
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(lines.join('')).toContain('resend_event_failed');
    }
  });
});
