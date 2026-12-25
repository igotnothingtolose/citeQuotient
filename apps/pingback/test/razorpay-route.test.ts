import { createHmac } from 'node:crypto';
import type { PaymentEvent } from '@cq/payments';
import { describe, expect, it, vi } from 'vitest';
import { createApp, MAX_EVENT_BYTES, type AppDeps } from '../src/app';
import type { PaymentEventStore } from '../src/payment-events';

// POST /razorpay/events (step 15 section 4.2; F8-18, SP-32).

const AT = new Date('2026-12-25T06:00:00.000Z');
const SECRET = 'a-made-up-webhook-secret-of-40-characters';
const CHARGED = JSON.stringify({
  entity: 'event',
  event: 'subscription.charged',
  created_at: 1_798_178_390,
  payload: {
    subscription: { entity: { id: 'sub_TestAAAAAAAAAA', status: 'active' } },
    payment: {
      entity: { id: 'pay_TestBBBBBBBBBB', email: 'priya@northlight.example', contact: '+919000000000' },
    },
  },
});

class FakeEventStore implements PaymentEventStore {
  readonly queued = new Map<string, PaymentEvent>();
  failWith: Error | undefined;
  hang = false;

  record(event: PaymentEvent): Promise<{ readonly duplicate: boolean }> {
    if (this.hang) return new Promise(() => undefined);
    if (this.failWith) return Promise.reject(this.failWith);
    const duplicate = this.queued.has(event.id);
    if (!duplicate) this.queued.set(event.id, event);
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
    env: options.env ?? { APP_ENV: 'test', RAZORPAY_WEBHOOK_SECRET: SECRET },
    sendTestError: () => Promise.resolve({ eventId: 'unused', delivered: true }),
    reportError,
    paymentEvents: store,
    log: (line) => lines.push(line),
    now: () => AT,
    queueTimeoutMs: 50,
  });
  const call = (body: string, { secret = SECRET, id = 'evt_1' } = {}) =>
    app.request('/razorpay/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-event-id': id,
        'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'),
      },
      body,
    });
  return { app, call, store, lines, reportError };
}

describe('POST /razorpay/events', () => {
  it('queues what changed, once a message, and logs no more than its ids', async () => {
    const { call, store, lines } = setup();
    const response = await call(CHARGED);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await call(CHARGED)).status).toBe(200);
    expect([...store!.queued.values()]).toEqual([
      {
        id: 'evt_1',
        type: 'subscription.charged',
        at: '2026-12-25T05:59:50.000Z',
        mandateId: 'sub_TestAAAAAAAAAA',
        linkId: null,
        paymentId: 'pay_TestBBBBBBBBBB',
        refundId: null,
      },
    ]);
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(
      [false, true].map((duplicate) => ({
        event: 'razorpay_event',
        type: 'subscription.charged',
        id: 'evt_1',
        received_at: AT.toISOString(),
        duplicate,
      })),
    );
    expect(lines.join('\n')).not.toMatch(/northlight|9000000000/);
  });

  it('answers 401 and queues nothing for a message that Razorpay did not sign', async () => {
    const { app, call, store, lines } = setup();
    expect((await call(CHARGED, { secret: 'somebody-elses-secret' })).status).toBe(401);
    expect((await app.request('/razorpay/events', { method: 'POST', body: CHARGED })).status).toBe(401);
    expect(store!.queued.size).toBe(0);
    expect(lines.every((line) => line.includes('razorpay_event_rejected'))).toBe(true);
  });

  it('thanks Razorpay for what we do not follow, and refuses what cannot be read', async () => {
    const { call, store } = setup();
    const other = JSON.stringify({ event: 'settlement.processed', created_at: 1, payload: {} });
    expect((await call(other)).status).toBe(200);
    expect((await call('{"event":')).status).toBe(400);
    expect((await call(CHARGED, { id: 'evt:1' })).status).toBe(400);
    expect((await call(`"${'x'.repeat(MAX_EVENT_BYTES)}"`)).status).toBe(413);
    expect(store!.queued.size).toBe(0);
  });

  it('answers 503 when the queue is away or slow, so Razorpay sends it again', async () => {
    const store = new FakeEventStore();
    store.failWith = new Error('redis is away');
    const failing = setup({ store });
    expect((await failing.call(CHARGED)).status).toBe(503);
    expect(failing.reportError).toHaveBeenCalledOnce();
    store.failWith = undefined;
    store.hang = true;
    expect((await setup({ store }).call(CHARGED)).status).toBe(503);
    expect((await setup({ store: null }).call(CHARGED)).status).toBe(503);
  });

  it('does not exist until the webhook has a secret', async () => {
    const { call } = setup({ env: { APP_ENV: 'test' } });
    expect((await call(CHARGED)).status).toBe(404);
  });
});
