import { describe, expect, it } from 'vitest';
import {
  addDays,
  closesAt,
  closingDay,
  dayOf,
  noticesDue,
  noticeWords,
  NOTICE_KINDS,
  periodFrom,
  startOfDay,
  type Day,
  type NoticePlan,
  type NoticeState,
  type RenewalPage,
  type TaxPlace,
} from '../src/index';

// The emails about a paid plan (step 15 sections 4.5 to 4.8). The requirements' example runs from 21 Nov to
// 20 Dec 2026 and renews on 21 Dec.

const MAHARASHTRA: TaxPlace = { sellerState: '09', country: 'IN', state: '27' };
const ABROAD: TaxPlace = { sellerState: '09', country: 'GB', state: null };
const NOVEMBER = periodFrom('2026-11-21', 'month');
const DECEMBER = periodFrom('2026-12-21', 'month');
const at = (day: Day, time = '10:00') => new Date(`${day}T${time}:00+05:30`);

const page = (opened: Day, over: Partial<RenewalPage> = {}): RenewalPage => ({
  id: 'page',
  openedAt: at(opened, '00:06'),
  ours: true,
  totalMinor: 2_949_882,
  renewsMinor: null,
  ...over,
});

/** Agency Growth by the month in rupees: above ₹15,000 with GST, so each renewal is paid by a link. */
const growth = (over: Partial<NoticePlan> = {}): NoticePlan => ({
  name: 'Agency Growth',
  status: 'active',
  currency: 'INR',
  place: MAHARASHTRA,
  interval: 'month',
  priceMinor: 2_499_900,
  period: NOVEMBER,
  paidUntil: NOVEMBER.end,
  ending: false,
  overdueSince: null,
  closesAt: null,
  next: { name: 'Agency Growth', interval: 'month', priceMinor: 2_499_900 },
  foundingEnds: false,
  mandateMinor: null,
  opening: false,
  page: null,
  ...over,
});

/** Agency Starter by a saved card, which pays its renewals by itself. */
const starter = (over: Partial<NoticePlan> = {}): NoticePlan => ({
  ...growth(),
  name: 'Agency Starter',
  priceMinor: 999_900,
  next: { name: 'Agency Starter', interval: 'month', priceMinor: 999_900 },
  mandateMinor: 1_179_882,
  ...over,
});

const state = (plan: NoticePlan | null, deletion: NoticeState['deletion'] = null): NoticeState => ({
  workspace: 'Northlight Digital',
  deletion,
  plan,
});

/** What is due at 10:00 on each day, as one line a change: "14 renewal". */
function story(from: Day, to: Day, on: (day: Day) => NoticeState): string[] {
  const lines: string[] = [];
  let before = '';
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const due = noticesDue(on(day), at(day))
      .map(({ kind, about }) => `${kind} ${about}`)
      .join(' + ');
    if (due !== before) lines.push(`${day}: ${due || 'nothing'}`);
    before = due;
  }
  return lines;
}

describe('which emails are due', () => {
  it('says nothing while a card pays the renewals by itself', () => {
    expect(story('2026-11-21', '2026-12-20', () => state(starter()))).toEqual([]);
    expect(noticesDue(state(null), at('2026-12-01'))).toEqual([]);
  });

  it('brings the payment link of a renewal, and a reminder 3 days before it (F8-12)', () => {
    const opened = growth({ page: page('2026-12-14') });
    expect(story('2026-12-10', '2026-12-21', (day) => state(day < '2026-12-14' ? growth() : opened))).toEqual(
      [
        '2026-12-14: renewal page',
        '2026-12-18: reminder 2026-12-21',
        // The new period has begun: whether it is late is for the days after to tell.
        '2026-12-21: nothing',
      ],
    );
  });

  it('brings one email, not two, when the page is opened in the last 3 days', () => {
    const late = page('2026-12-18', { renewsMinor: 1_179_882, totalMinor: 1_179_882 });
    expect(
      story('2026-12-17', '2026-12-20', (day) =>
        // Its card was approved for another amount, so it is given up three days before the renewal.
        state(
          day < '2026-12-18'
            ? starter({ mandateMinor: 707_882 })
            : starter({ mandateMinor: null, page: late }),
        ),
      ),
    ).toEqual(['2026-12-18: renewal page']);
    // In the seconds before the page is there, nothing goes out either.
    expect(
      noticesDue(state(starter({ mandateMinor: null, opening: true })), at('2026-12-18', '00:05')),
    ).toEqual([]);
  });

  it('reminds of a renewal whose page the Owner opened, or that could not be opened', () => {
    const days = (plan: NoticePlan) => story('2026-12-14', '2026-12-20', () => state(plan));
    expect(days(growth({ page: page('2026-12-15', { ours: false }) }))).toEqual([
      '2026-12-18: reminder 2026-12-21',
    ]);
    expect(days(growth())).toEqual(['2026-12-18: reminder 2026-12-21']);
  });

  it('asks for nothing that is paid ahead, or that ends', () => {
    const days = (plan: NoticePlan) => story('2026-12-14', '2026-12-20', () => state(plan));
    expect(days(growth({ paidUntil: DECEMBER.end }))).toEqual([]);
    expect(days(growth({ ending: true }))).toEqual([]);
  });

  it('writes on days 1, 3 and 7 after a failed renewal, then of the pause and the deletion (F8-14)', () => {
    const failed = at('2026-12-21', '08:15');
    const paused = at('2026-12-29', '00:05');
    const late = starter({ status: 'past_due', period: DECEMBER, overdueSince: failed });
    const stopped = { ...late, status: 'paused', closesAt: closesAt(paused) } as const;
    expect(story('2026-12-21', '2027-02-10', (day) => state(day < '2026-12-29' ? late : stopped))).toEqual([
      '2026-12-22: overdue 2026-12-22',
      '2026-12-24: overdue 2026-12-24',
      '2026-12-28: overdue 2026-12-28',
      '2026-12-29: paused 2027-01-28',
      '2027-01-21: closing 2027-01-28',
    ]);
  });

  it('writes when a cancelled plan is over, and a week before its data goes (F8-13, SP-33)', () => {
    const over = starter({ status: 'cancelled', ending: true, closesAt: startOfDay('2027-01-20') });
    expect(story('2026-12-21', '2027-01-20', () => state(over))).toEqual([
      '2026-12-21: ended 2027-01-20',
      '2027-01-13: closing 2027-01-20',
    ]);
  });

  it('gives notice of the list price 30 days before it, with the payment link beside it when that is due', () => {
    const founding = (over: Partial<NoticePlan>) =>
      state(
        growth({
          period: periodFrom('2028-11-21', 'month'),
          paidUntil: startOfDay('2028-12-21'),
          priceMinor: 1_499_900,
          foundingEnds: true,
          ...over,
        }),
      );
    expect(
      story('2028-11-21', '2028-12-20', (day) =>
        founding(day < '2028-12-14' ? {} : { page: page('2028-12-14') }),
      ),
    ).toEqual([
      '2028-11-21: founding 2028-12-21',
      '2028-12-14: founding 2028-12-21 + renewal page',
      '2028-12-18: founding 2028-12-21 + reminder 2028-12-21',
    ]);
    expect(noticesDue(founding({}), at('2028-11-20'))).toEqual([]);
  });

  it('says only when a workspace goes that its Owner deletes', () => {
    const deletion = { askedAt: at('2026-12-10'), at: at('2027-01-09') };
    for (const plan of [
      null,
      growth({ page: page('2026-12-14') }),
      starter({ status: 'cancelled', closesAt: startOfDay('2026-12-20') }),
    ])
      // Nothing once the day has come: "cancel it before that day" would be too late.
      expect(story('2026-12-10', '2027-01-20', () => state(plan, deletion))).toEqual([
        '2027-01-02: closing 2027-01-09',
        '2027-01-09: nothing',
      ]);
  });
});

describe('what they say', () => {
  const words = (of: NoticeState, now: Date) => noticeWords(of, noticesDue(of, now)[0]!, now);

  it('asks for a renewal that a link pays', () => {
    const asked = state(growth({ page: page('2026-12-14') }));
    expect(words(asked, at('2026-12-14'))).toEqual({
      subject: 'Your renewal on 21 Dec: ₹29,498.82 to pay',
      paragraphs: [
        'On 21 Dec 2026 the Agency Growth plan of Northlight Digital renews: ₹24,999.00 a month + 18% GST = ₹29,498.82.',
        'In India a renewal above ₹15,000 cannot be charged by itself, so each one comes with a payment link.',
        'Pay it before that day and nothing changes. The tax invoice is on the billing page soon after.',
      ],
      button: { label: 'Pay ₹29,498.82', to: 'page' },
    });
    expect(words(asked, at('2026-12-18'))).toEqual({
      subject: 'Reminder: your renewal on 21 Dec is not paid yet',
      paragraphs: [
        'The renewal of the Agency Growth plan of Northlight Digital on 21 Dec 2026 is not paid yet: ₹24,999.00 a month + 18% GST = ₹29,498.82.',
        'Pay it before that day and nothing changes. If it is still not paid on 29 Dec 2026, tracking pauses.',
      ],
      button: { label: 'Pay ₹29,498.82', to: 'page' },
    });
    // Without a page, the billing page opens one.
    expect(words(state(growth()), at('2026-12-18')).button).toEqual({
      label: 'Pay the renewal',
      to: 'billing',
    });
  });

  it('says why a renewal that a card could pay is asked for, and what the page approves', () => {
    const abroad = state(
      starter({
        currency: 'USD',
        place: ABROAD,
        mandateMinor: null,
        next: { name: 'Agency Starter', interval: 'month', priceMinor: 11_900 },
        page: page('2026-12-18', { totalMinor: 11_900, renewsMinor: 11_900 }),
      }),
    );
    expect(words(abroad, at('2026-12-18')).paragraphs.slice(0, 2)).toEqual([
      'On 21 Dec 2026 the Agency Starter plan of Northlight Digital renews: $119.00 a month · export of services, no GST.',
      'No payment method is approved for it, so it is paid on Razorpay’s page. That approves the renewals after it as well: $119.00 a month.',
    ]);
  });

  it('counts the days of a failed payment as the banner on every page does', () => {
    const late = (over: Partial<NoticePlan> = {}) =>
      state(
        starter({ status: 'past_due', period: DECEMBER, overdueSince: at('2026-12-21', '08:15'), ...over }),
      );
    const cost = '₹9,999.00 a month + 18% GST = ₹11,798.82';
    const pause =
      'If it is still not paid on 29 Dec 2026, tracking pauses, and reports and alerts with it. Your data is kept for 30 days after that.';
    expect(words(late(), at('2026-12-22'))).toEqual({
      subject: 'Your renewal of 21 Dec was not paid',
      paragraphs: [
        `The renewal of the Agency Starter plan of Northlight Digital on 21 Dec 2026 was not paid: ${cost}.`,
        'Your bank is asked again each day until 24 Dec, so it may still go through by itself. You can also pay it now from the billing page, with the same payment method or another one.',
        pause,
      ],
      button: { label: 'Pay the renewal', to: 'billing' },
    });
    expect(words(late(), at('2026-12-24'))).toMatchObject({
      subject: 'Your renewal of 21 Dec is still not paid',
      paragraphs: [
        `The renewal of the Agency Starter plan of Northlight Digital on 21 Dec 2026 is still not paid: ${cost}.`,
        'Your bank is asked again today, for the last time, so it may still go through by itself. You can also pay it now from the billing page, with the same payment method or another one.',
        pause,
      ],
    });
    // Razorpay has given up by now, and a payment page stands ready.
    const asked = late({ mandateMinor: null, page: page('2026-12-24', { totalMinor: 1_179_882 }) });
    expect(words(asked, at('2026-12-28'))).toMatchObject({
      subject: 'Tracking pauses on 29 Dec: your renewal is not paid',
      paragraphs: [
        expect.any(String) as unknown,
        'You can pay it now on Razorpay’s page, with the same payment method or another one.',
        pause,
      ],
      button: { label: 'Pay ₹11,798.82', to: 'page' },
    });
  });

  it('gives notice of the deletion with its day, when tracking pauses and when a plan is over', () => {
    const kept = [
      'The data is kept until 28 Jan 2027. On that day the account closes and its projects, prompts, answers and reports are deleted. We write to you once more a week before.',
      'Choose a plan before then, and everything goes on where it stopped. Until that day you can also download a copy of your data from the billing page.',
    ];
    const paused = state(
      starter({ status: 'paused', period: DECEMBER, closesAt: closesAt(at('2026-12-29', '00:05')) }),
    );
    expect(words(paused, at('2026-12-29'))).toEqual({
      subject: 'Tracking is paused: your renewal was not paid',
      paragraphs: [
        'The renewal of the Agency Starter plan of Northlight Digital on 21 Dec 2026 was not paid, so tracking is paused. Reports, alerts and shared links have stopped too.',
        ...kept,
      ],
      button: { label: 'Choose a plan', to: 'billing' },
    });
    const ended = state(starter({ status: 'cancelled', closesAt: startOfDay('2027-01-28') }));
    expect(words(ended, at('2026-12-29'))).toEqual({
      subject: 'Your Agency Starter plan has ended',
      paragraphs: [
        'The Agency Starter plan of Northlight Digital has ended, as you asked. Tracking, reports, alerts and shared links have stopped.',
        ...kept,
      ],
      button: { label: 'Choose a plan', to: 'billing' },
    });
  });

  it('names the day of a deletion that will be true, a week ahead at the least', () => {
    const stopped = state(starter({ status: 'paused', closesAt: startOfDay('2027-01-28') }));
    expect(words(stopped, at('2027-01-21')).subject).toBe('On 28 Jan 2027 your data is deleted');
    // Our mail service was away for two days: the account closes two days later.
    expect(words(stopped, at('2027-01-23')).subject).toBe('On 30 Jan 2027 your data is deleted');
    expect(words(stopped, at('2027-01-23')).paragraphs[0]).toBe(
      'The plan of Northlight Digital has stopped and no other was chosen, so its account closes on 30 Jan 2027. Then its projects, prompts, answers and reports are deleted, which cannot be undone.',
    );
    expect(words(stopped, at('2027-01-23')).paragraphs[2]).toBe(
      'Until then you can download a copy of your data from the billing page, and your invoices. We keep the invoices ourselves, as the law asks.',
    );
    expect(closingDay('2027-01-28', at('2027-01-21', '00:01'))).toBe('2027-01-28');
    expect(closingDay('2027-01-28', at('2027-02-01'))).toBe('2027-02-08');
  });

  it('reminds an Owner of the deletion they asked for, on the day they were told', () => {
    const deletion = { askedAt: at('2026-12-10'), at: at('2027-01-09') };
    expect(words(state(null, deletion), at('2027-01-05'))).toEqual({
      subject: 'On 9 Jan 2027 Northlight Digital is deleted',
      paragraphs: [
        'As you asked on 10 Dec 2026, the workspace Northlight Digital is deleted on 9 Jan 2027, with its projects, prompts, answers and reports. That cannot be undone.',
        'If you want to keep it, cancel the deletion in its settings before that day. Until then you can download a copy of its data from the billing page.',
        'We keep your invoices, if there are any, as the law asks.',
      ],
      button: { label: 'Open the settings', to: 'settings' },
    });
  });

  it('tells a founding agency what the plan costs after its 24 months (F8-11)', () => {
    const founding = (mandateMinor: number | null) =>
      state(
        starter({
          period: periodFrom('2028-11-21', 'month'),
          paidUntil: startOfDay('2028-12-21'),
          priceMinor: 599_900,
          mandateMinor,
          foundingEnds: true,
        }),
      );
    expect(words(founding(707_882), at('2028-11-21'))).toEqual({
      subject: 'Your founding price ends on 21 Dec 2028',
      paragraphs: [
        'Northlight Digital was one of our first agencies, and its founding price for Agency Starter was kept for 24 months. It ends with the period that is paid for now.',
        'From 21 Dec 2028 the plan costs ₹9,999.00 a month + 18% GST = ₹11,798.82. Until then nothing changes.',
        'Your payment method was approved for the old price. Approve the new one on the billing page when it suits you, or we send you a payment page before the renewal.',
      ],
      button: { label: 'Open the billing page', to: 'billing' },
    });
    // Approved already, or paid by a link each time.
    for (const mandate of [1_179_882, null])
      expect(words(founding(mandate), at('2028-11-21')).paragraphs[2]).toBe(
        'The billing page shows how the renewal is paid. You can change or cancel the plan there too.',
      );
  });

  it('has words for every kind, and none for a plan that is not there', () => {
    expect(() => noticeWords(state(null), { kind: 'paused', about: dayOf(new Date()) }, new Date())).toThrow(
      'needs the plan',
    );
    expect(NOTICE_KINDS).toHaveLength(7);
  });
});
