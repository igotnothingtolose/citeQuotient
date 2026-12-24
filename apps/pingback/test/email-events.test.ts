import { describe, expect, it } from 'vitest';
import { isSigned, readEmailEvent, SIGNED_WITHIN_MS } from '../src/email-events';
import { ADDRESS, DELIVERY, resendMessage, signatureOf, WEBHOOK_SECRET } from './resend';

// What Resend says of the report emails (step 13; F6-11, F6-14), before the worker hears of it.

const RECEIVED = new Date('2026-12-01T03:31:09Z');

describe('the signature', () => {
  it('is checked as Svix documents it: its own example passes', () => {
    // From https://docs.svix.com/receiving/verifying-payloads/how-manual
    const headers = {
      id: 'msg_loFOjxBNrRLzqYUf',
      timestamp: '1731705121',
      signature: 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=',
    };
    const body = '{"event_type":"ping","data":{"success":true}}';
    const then = new Date(1731705121 * 1000);
    expect(isSigned('whsec_plJ3nmyCDGBKInavdOK15jsl', headers, body, then)).toBe(true);
    expect(isSigned('whsec_plJ3nmyCDGBKInavdOK15jsm', headers, body, then)).toBe(false);
    expect(isSigned('whsec_plJ3nmyCDGBKInavdOK15jsl', headers, `${body} `, then)).toBe(false);
  });

  const body = resendMessage('email.delivered');
  const seconds = RECEIVED.getTime() / 1000;
  const signed = (over: { id?: string; timestamp?: string; signature?: string } = {}) =>
    isSigned(
      WEBHOOK_SECRET,
      {
        id: 'msg_1',
        timestamp: String(seconds),
        signature: signatureOf(WEBHOOK_SECRET, 'msg_1', seconds, body),
        ...over,
      },
      body,
      RECEIVED,
    );

  it('covers the id, the time and the body', () => {
    expect(signed()).toBe(true);
    expect(signed({ id: 'msg_2' })).toBe(false);
    expect(signed({ timestamp: String(seconds + 1) })).toBe(false);
  });

  it('may be one of several, while a secret is being changed for another', () => {
    const good = signatureOf(WEBHOOK_SECRET, 'msg_1', seconds, body);
    const other = signatureOf(`whsec_${Buffer.alloc(24, 9).toString('base64')}`, 'msg_1', seconds, body);
    expect(signed({ signature: `${other} ${good}` })).toBe(true);
    expect(signed({ signature: other })).toBe(false);
  });

  it('refuses a missing, malformed or other-version signature', () => {
    for (const signature of [
      '',
      'v1',
      'v1,',
      'v1,abc',
      signatureOf(WEBHOOK_SECRET, 'msg_1', seconds, body).replace('v1', 'v2'),
    ])
      expect(signed({ signature }), signature).toBe(false);
    expect(signed({ timestamp: '' })).toBe(false);
    expect(signed({ timestamp: '1e9' })).toBe(false);
    expect(
      isSigned(WEBHOOK_SECRET, { id: undefined, timestamp: undefined, signature: undefined }, body, RECEIVED),
    ).toBe(false);
  });

  it('refuses an old message sent again', () => {
    const at = (offsetMs: number) => {
      const when = Math.floor((RECEIVED.getTime() + offsetMs) / 1000);
      return signed({
        timestamp: String(when),
        signature: signatureOf(WEBHOOK_SECRET, 'msg_1', when, body),
      });
    };
    expect(at(-SIGNED_WITHIN_MS)).toBe(true);
    expect(at(-SIGNED_WITHIN_MS - 1000)).toBe(false);
    expect(at(SIGNED_WITHIN_MS + 1000)).toBe(false);
  });
});

describe('reading a message', () => {
  const read = (type: string, data?: Record<string, unknown>, tags?: unknown) =>
    readEmailEvent(resendMessage(type, data, tags), RECEIVED);

  it('says what became of which delivery, and when', () => {
    expect(read('email.delivered')).toEqual({
      kind: 'delivered',
      delivery: DELIVERY,
      at: '2026-12-01T03:31:07.250Z',
      detail: null,
    });
    expect(read('email.opened')).toMatchObject({ kind: 'opened' });
    expect(read('email.complained')).toMatchObject({ kind: 'complained' });
  });

  it('keeps what the receiving server said, without the address', () => {
    const bounce = {
      message: 'The recipient’s mail server rejected the email.',
      type: 'Permanent',
      subType: 'General',
      diagnosticCode: [`smtp; 550 5.1.1 <${ADDRESS}>: Recipient address rejected:\r\n User unknown`],
    };
    const event = read('email.bounced', { bounce });
    expect(event).toMatchObject({
      kind: 'bounced',
      detail: '550 5.1.1 <the address>: Recipient address rejected: User unknown',
    });
    expect(JSON.stringify(event)).not.toContain('@');
    expect(read('email.bounced', { bounce: { message: 'Mailbox full' } })).toMatchObject({
      detail: 'Mailbox full',
    });
    expect(read('email.failed', { failed: { reason: 'reached_daily_quota' } })).toMatchObject({
      kind: 'failed',
      detail: 'reached_daily_quota',
    });
    expect(read('email.bounced', { bounce: { message: 'x'.repeat(2_000) } })).toMatchObject({
      detail: 'x'.repeat(300),
    });
  });

  it('counts an address Resend no longer writes to as one that came back', () => {
    expect(
      read('email.suppressed', { suppressed: { message: 'It bounced before.', type: 'Bounce' } }),
    ).toMatchObject({
      kind: 'bounced',
      detail: 'It bounced before.',
    });
  });

  it('finds our tag in either of the shapes tags come in', () => {
    expect(read('email.opened', {}, [{ name: 'delivery', value: DELIVERY }])).toMatchObject({
      delivery: DELIVERY,
    });
  });

  it('leaves alone what is about no report, or about nothing we count', () => {
    expect(read('email.delivered', {}, {})).toBe('ignored');
    expect(read('email.delivered', {}, null)).toBe('ignored');
    expect(read('email.delivered', {}, { delivery: 'not-ours' })).toBe('ignored');
    for (const type of [
      'email.sent',
      'email.clicked',
      'email.delivery_delayed',
      'contact.created',
      'constructor',
    ])
      expect(read(type), type).toBe('ignored');
  });

  it('knows a message it cannot read', () => {
    for (const body of ['', 'not json', '[]', 'null', '{"data":{}}', '{"type":7}'])
      expect(readEmailEvent(body, RECEIVED), body).toBeNull();
  });

  it('takes the time it came for one without a time', () => {
    const body = JSON.stringify({
      type: 'email.opened',
      created_at: 'soon',
      data: { tags: { delivery: DELIVERY } },
    });
    expect(readEmailEvent(body, RECEIVED)).toMatchObject({ at: RECEIVED.toISOString() });
  });
});
