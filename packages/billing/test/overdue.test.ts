import { describe, expect, it } from 'vitest';
import {
  CURRENCIES,
  SUBSCRIPTION_EVENTS,
  SUBSCRIPTION_STATUSES,
  closesAt,
  dayOf,
  isLive,
  lastNoticeAt,
  nextStatus,
  overdueDays,
  overdueEmailsDue,
  pauseIsDue,
  providerFor,
  type SubscriptionStatus,
} from '../src/index';

const at = (day: string, time = '10:00') => new Date(`${day}T${time}:00+05:30`);

describe('a renewal that was not paid (F8-14)', () => {
  const failed = at('2026-12-21', '08:15');

  it('has emails on days 1, 3 and 7 and pauses on day 8, as the prototype’s banner dates them', () => {
    expect(overdueDays(failed)).toEqual({
      failed: '2026-12-21',
      emails: ['2026-12-22', '2026-12-24', '2026-12-28'],
      pause: '2026-12-29',
    });
  });

  it('steps through the days', () => {
    const steps = ['21', '22', '23', '24', '27', '28', '29'].map((day) => {
      const now = at(`2026-12-${day}`);
      return [day, overdueEmailsDue(failed, now), pauseIsDue(failed, now)];
    });
    expect(steps).toEqual([
      ['21', 0, false],
      ['22', 1, false],
      ['23', 1, false],
      ['24', 2, false],
      ['27', 2, false],
      ['28', 3, false],
      ['29', 3, true],
    ]);
  });

  it('keeps the data for 30 days after the pause, with a last notice a week before the end', () => {
    const closes = closesAt(at('2026-12-29', '00:05'));
    expect(dayOf(closes)).toBe('2027-01-28');
    expect(dayOf(lastNoticeAt(closes))).toBe('2027-01-21');
  });
});

describe('the subscription’s life (F8-18)', () => {
  it('moves only as the rules say', () => {
    const table = Object.fromEntries(
      SUBSCRIPTION_STATUSES.map((status) => [
        status,
        SUBSCRIPTION_EVENTS.map((event) => nextStatus(status, event)),
      ]),
    );
    expect(SUBSCRIPTION_EVENTS).toEqual(['paid', 'failed', 'waited', 'ended']);
    expect(table).toEqual({
      trialing: ['active', null, null, null],
      active: ['active', 'past_due', null, 'cancelled'],
      past_due: ['active', 'past_due', 'paused', 'cancelled'],
      paused: ['active', 'paused', null, 'cancelled'],
      cancelled: ['active', null, null, null],
    });
  });

  it('takes rupees through Razorpay and other money through its international payments', () => {
    expect(CURRENCIES.map(providerFor)).toEqual([
      'razorpay',
      'razorpay_international',
      'razorpay_international',
    ]);
  });

  it('goes from a failed renewal to the pause and back with a payment', () => {
    let status: SubscriptionStatus = 'active';
    const seen = (['failed', 'failed', 'waited', 'paid'] as const).map((event) => {
      status = nextStatus(status, event) ?? status;
      return [status, isLive(status)];
    });
    expect(seen).toEqual([
      ['past_due', true],
      ['past_due', true],
      ['paused', false],
      ['active', true],
    ]);
    expect(isLive('trialing')).toBe(true);
    expect(isLive('cancelled')).toBe(false);
  });
});
