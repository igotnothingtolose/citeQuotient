import type { SendOutcome } from '@cq/emails/transport';
import { describe, expect, it, vi } from 'vitest';
import { mailer, refusalWords, restAfter } from '../src/reports/mailer';

// How the report emails treat the mail service (step 13 section 4.5).

const refusal = (over: Partial<Extract<SendOutcome, { ok: false }>>): SendOutcome => ({
  ok: false,
  reason: 'later',
  status: 500,
  code: null,
  waitMs: null,
  ...over,
});
const MESSAGE = { to: 'meera@corvana.example', subject: 's', html: 'h', text: 't' };
const MINUTE = 60_000;

describe('leaving the mail service alone', () => {
  it.each<[string, SendOutcome, number]>([
    ['nothing after an email that went', { ok: true, id: '1' }, 0],
    ['nothing after one that it will never take', refusal({ reason: 'refused', status: 422 }), 0],
    ['nothing after one that is still on its way', refusal({ status: 409 }), 0],
    ['as long as it asks', refusal({ status: 429, waitMs: 3_000 }), 3_000],
    ['half an hour at most', refusal({ status: 503, waitMs: 24 * 60 * MINUTE }), 30 * MINUTE],
    ['a minute when it is away', refusal({ status: null }), MINUTE],
    [
      'half an hour once the day’s emails are used up',
      refusal({ status: 429, code: 'daily_quota_exceeded', waitMs: 1 }),
      30 * MINUTE,
    ],
    [
      'ten minutes while its key or our domain is not accepted',
      refusal({ reason: 'setup', status: 403 }),
      10 * MINUTE,
    ],
  ])('waits %s', (_, outcome, ms) => {
    expect(restAfter(outcome)).toBe(ms);
  });

  it('rests until then, and longer when it is told so again', async () => {
    let now = 0;
    const outcomes = [refusal({ waitMs: 5_000 }), refusal({ waitMs: 1_000 })];
    const send = vi.fn(() => Promise.resolve(outcomes.shift()!));
    const mail = mailer(send, () => new Date(now));
    expect(mail.resting()).toBe(false);
    await mail.send(MESSAGE, 'key-1');
    expect(send).toHaveBeenCalledWith(MESSAGE, 'key-1');
    expect(mail.resting()).toBe(true);
    await mail.send(MESSAGE, 'key-2');
    now = 4_999;
    expect(mail.resting()).toBe(true);
    now = 5_000;
    expect(mail.resting()).toBe(false);
  });
});

describe('what a log says of a refusal', () => {
  it('is its status and the service’s own name for it', () => {
    const words = (over: Parameters<typeof refusal>[0]) =>
      refusalWords(refusal(over) as Extract<SendOutcome, { ok: false }>);
    expect(words({ status: null })).toBe('no answer');
    expect(words({ status: 502 })).toBe('HTTP 502');
    expect(words({ status: 429, code: 'rate_limit_exceeded' })).toBe('HTTP 429, rate_limit_exceeded');
  });
});
