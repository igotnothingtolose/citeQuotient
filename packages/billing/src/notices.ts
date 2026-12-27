import { addDays, dayOf, longDay, shortDay, type Day, type Interval, type Period } from './dates';
import { foundingNoticeOn } from './founding';
import { formatMoney, formatPrice, type Currency } from './money';
import {
  KEEP_DAYS,
  LAST_NOTICE_DAYS,
  lastNoticeAt,
  overdueDays,
  overdueEmailsDue,
  PAUSE_DAY,
  PROVIDER_RETRY_DAYS,
} from './overdue';
import { priceWords } from './prices';
import { reminderOn } from './renewal';
import { AUTO_DEBIT_LIMIT_MINOR, taxOn, type TaxPlace } from './tax';

/**
 * The emails about a plan that is paid for (step 15 sections 4.5 to 4.8; F8-11 to F8-14, SP-33). Which are
 * due is told from how things stand and not from what happened, so one that is overtaken by a payment is
 * never sent. They go to the Owner alone, who holds the billing (FD-15).
 *
 * - `founding`: the founding price ends with the period, 30 days ahead;
 * - `renewal`: the payment page of a renewal that nothing pays by itself;
 * - `reminder`: 3 days before that renewal, while it is not paid;
 * - `overdue`: days 1, 3 and 7 after a renewal that was not paid;
 * - `paused`, `ended`: the plan stopped, with the day on which its data is deleted;
 * - `closing`: the last word, a week before a deletion.
 */
export const NOTICE_KINDS = [
  'founding',
  'renewal',
  'reminder',
  'overdue',
  'paused',
  'ended',
  'closing',
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export interface Notice {
  readonly kind: NoticeKind;
  /** The occasion, so that each is told of once: a day, or the payment page that the email brings. */
  readonly about: string;
}

/** The payment page of a renewal, while it can be used. */
export interface RenewalPage {
  readonly id: string;
  readonly openedAt: Date;
  /** Nobody asked for it, so nobody knows its address yet. */
  readonly ours: boolean;
  readonly totalMinor: number;
  /** What it approves for each renewal after this one; null when it pays for this one alone. */
  readonly renewsMinor: number | null;
}

export interface NoticePlan {
  readonly name: string;
  readonly status: 'active' | 'past_due' | 'paused' | 'cancelled';
  readonly currency: Currency;
  readonly place: TaxPlace;
  readonly interval: Interval;
  readonly priceMinor: number;
  readonly period: Period;
  /** The end of the last period that is paid for. */
  readonly paidUntil: Date;
  readonly ending: boolean;
  readonly overdueSince: Date | null;
  readonly closesAt: Date | null;
  /** What the next period is on. */
  readonly next: { readonly name: string; readonly interval: Interval; readonly priceMinor: number };
  /** The next period is the first at the list price, because the founding price ends (F8-11). */
  readonly foundingEnds: boolean;
  /** What the mandate that lives charges, tax included; null without one. */
  readonly mandateMinor: number | null;
  /** A payment page is being opened. */
  readonly opening: boolean;
  readonly page: RenewalPage | null;
}

export interface NoticeState {
  /** The workspace's name. */
  readonly workspace: string;
  /** Its Owner asked to delete it. */
  readonly deletion: { readonly askedAt: Date; readonly at: Date } | null;
  /** The plan it pays for, or paid for until it stopped. */
  readonly plan: NoticePlan | null;
}

/** The emails that are due as things stand, in the order they are to be read. */
export function noticesDue({ deletion, plan }: NoticeState, now: Date): Notice[] {
  // It goes on that day, whatever becomes of its plan. After that nobody can cancel it any more.
  if (deletion) {
    const isAhead = now >= lastNoticeAt(deletion.at) && now < deletion.at;
    return isAhead ? [{ kind: 'closing', about: dayOf(deletion.at) }] : [];
  }
  if (!plan) return [];
  const { status, period, closesAt, overdueSince, page } = plan;
  const today = dayOf(now);

  if (closesAt) {
    const kind = now >= lastNoticeAt(closesAt) ? 'closing' : status === 'paused' ? 'paused' : 'ended';
    return [{ kind, about: dayOf(closesAt) }];
  }
  if (overdueSince) {
    // Only the last: after an outage of ours nobody gets three at once.
    const day = overdueDays(overdueSince).emails[overdueEmailsDue(overdueSince, now) - 1];
    return day ? [{ kind: 'overdue', about: day }] : [];
  }
  if (plan.ending || now >= period.end) return [];

  const renewal = dayOf(period.end);
  const due: Notice[] = [];
  if (plan.foundingEnds && today >= foundingNoticeOn(renewal)) due.push({ kind: 'founding', about: renewal });
  const isNext = plan.paidUntil.getTime() === period.end.getTime();
  if (!isNext || plan.mandateMinor !== null || plan.opening) return due;
  const reminder = reminderOn(period);
  // A page that is opened this late brings an email of its own, and no reminder beside it.
  if (page?.ours && (today < reminder || dayOf(page.openedAt) >= reminder))
    due.push({ kind: 'renewal', about: page.id });
  else if (today >= reminder) due.push({ kind: 'reminder', about: renewal });
  return due;
}

// What they say ------------------------------------------------------------------------------------

export interface NoticeWords {
  readonly subject: string;
  readonly paragraphs: readonly string[];
  /** Its button, and where that leads: the provider's page, our billing page or the workspace's settings. */
  readonly button: { readonly label: string; readonly to: 'page' | 'billing' | 'settings' };
}

const DATA = 'its projects, prompts, answers and reports';
const CHOOSE = { label: 'Choose a plan', to: 'billing' } as const;

export function noticeWords(state: NoticeState, notice: Notice, now: Date): NoticeWords {
  const { workspace, deletion, plan } = state;
  if (deletion) return deletionWords(workspace, deletion);
  if (!plan) throw new RangeError('an email about a plan needs the plan');
  const ofIt = (name: string) => `the ${name} plan of ${workspace}`;
  switch (notice.kind) {
    case 'founding':
      return foundingWords(workspace, plan);
    case 'renewal':
    case 'reminder':
      return renewalWords(ofIt(plan.next.name), notice.kind, plan);
    case 'overdue':
      return overdueWords(ofIt(plan.name), plan, now);
    case 'paused':
      return {
        subject: 'Tracking is paused: your renewal was not paid',
        paragraphs: [
          `The renewal of ${ofIt(plan.name)} on ${longDay(dayOf(plan.period.start))} was not paid, so tracking is paused. Reports, alerts and shared links have stopped too.`,
          ...keptWords(notice.about),
        ],
        button: CHOOSE,
      };
    case 'ended':
      return {
        subject: `Your ${plan.name} plan has ended`,
        paragraphs: [
          `The ${plan.name} plan of ${workspace} has ended, as you asked. Tracking, reports, alerts and shared links have stopped.`,
          ...keptWords(notice.about),
        ],
        button: CHOOSE,
      };
    case 'closing': {
      const day = closingDay(notice.about, now);
      return {
        subject: `On ${longDay(day)} your data is deleted`,
        paragraphs: [
          `The plan of ${workspace} has stopped and no other was chosen, so its account closes on ${longDay(day)}. Then ${DATA} are deleted, which cannot be undone.`,
          'To keep them, choose a plan before that day. Everything goes on where it stopped.',
          'Until then you can download a copy of your data from the billing page, and your invoices. We keep the invoices ourselves, as the law asks.',
        ],
        button: CHOOSE,
      };
    }
  }
}

/** The day an account closes when its last notice goes today: never less than a week ahead. */
export function closingDay(closes: Day, now: Date): Day {
  const earliest = addDays(dayOf(now), LAST_NOTICE_DAYS);
  return closes > earliest ? closes : earliest;
}

const keptWords = (closes: Day): string[] => [
  `The data is kept until ${longDay(closes)}. On that day the account closes and ${DATA} are deleted. We write to you once more a week before.`,
  'Choose a plan before then, and everything goes on where it stopped. Until that day you can also download a copy of your data from the billing page.',
];

function deletionWords(
  workspace: string,
  { askedAt, at }: NonNullable<NoticeState['deletion']>,
): NoticeWords {
  const day = longDay(dayOf(at));
  return {
    subject: `On ${day} ${workspace} is deleted`,
    paragraphs: [
      `As you asked on ${longDay(dayOf(askedAt))}, the workspace ${workspace} is deleted on ${day}, with ${DATA}. That cannot be undone.`,
      'If you want to keep it, cancel the deletion in its settings before that day. Until then you can download a copy of its data from the billing page.',
      'We keep your invoices, if there are any, as the law asks.',
    ],
    button: { label: 'Open the settings', to: 'settings' },
  };
}

function foundingWords(workspace: string, plan: NoticePlan): NoticeWords {
  const { currency, place, next, mandateMinor } = plan;
  const day = longDay(dayOf(plan.period.end));
  return {
    subject: `Your founding price ends on ${day}`,
    paragraphs: [
      `${workspace} was one of our first agencies, and its founding price for ${plan.name} was kept for 24 months. It ends with the period that is paid for now.`,
      `From ${day} the plan costs ${priceWords(next.priceMinor, next.interval, currency, place)}. Until then nothing changes.`,
      mandateMinor !== null && mandateMinor !== taxOn(next.priceMinor, place).total
        ? 'Your payment method was approved for the old price. Approve the new one on the billing page when it suits you, or we send you a payment page before the renewal.'
        : 'The billing page shows how the renewal is paid. You can change or cancel the plan there too.',
    ],
    button: { label: 'Open the billing page', to: 'billing' },
  };
}

/** The button of an email that asks for money. */
const payButton = ({ page, currency }: NoticePlan): NoticeWords['button'] =>
  page
    ? { label: `Pay ${formatMoney(page.totalMinor, currency)}`, to: 'page' }
    : { label: 'Pay the renewal', to: 'billing' };

function renewalWords(theirs: string, kind: 'renewal' | 'reminder', plan: NoticePlan): NoticeWords {
  const { currency, place, next, page } = plan;
  const day = dayOf(plan.period.end);
  const price = priceWords(next.priceMinor, next.interval, currency, place);
  const button = payButton(plan);
  if (kind === 'reminder')
    return {
      subject: `Reminder: your renewal on ${shortDay(day)} is not paid yet`,
      paragraphs: [
        `The renewal of ${theirs} on ${longDay(day)} is not paid yet: ${price}.`,
        `Pay it before that day and nothing changes. If it is still not paid on ${longDay(addDays(day, PAUSE_DAY))}, tracking pauses.`,
      ],
      button,
    };
  if (!page) throw new RangeError('an email that brings a payment page needs the page');
  return {
    subject: `Your renewal on ${shortDay(day)}: ${formatMoney(page.totalMinor, currency)} to pay`,
    paragraphs: [
      `On ${longDay(day)} ${theirs} renews: ${price}.`,
      page.renewsMinor === null
        ? `In India a renewal above ${formatPrice(AUTO_DEBIT_LIMIT_MINOR, 'INR')} cannot be charged by itself, so each one comes with a payment link.`
        : `No payment method is approved for it, so it is paid on Razorpay’s page. That approves the renewals after it as well: ${formatMoney(page.renewsMinor, currency)} a ${next.interval}.`,
      'Pay it before that day and nothing changes. The tax invoice is on the billing page soon after.',
    ],
    button,
  };
}

function overdueWords(theirs: string, plan: NoticePlan, now: Date): NoticeWords {
  const { currency, place, period, overdueSince, mandateMinor, page } = plan;
  if (!overdueSince) throw new RangeError('a renewal that is paid is not overdue');
  const { failed, pause } = overdueDays(overdueSince);
  const nth = overdueEmailsDue(overdueSince, now);
  const day = dayOf(period.start);
  const today = dayOf(now);
  const lastTry = addDays(failed, Math.max(...PROVIDER_RETRY_DAYS));
  const stands = nth === 1 ? 'was not paid' : 'is still not paid';
  const where = `${page ? 'on Razorpay’s page' : 'from the billing page'}, with the same payment method or another one.`;
  return {
    subject:
      nth === 3
        ? `Tracking pauses on ${shortDay(pause)}: your renewal is not paid`
        : `Your renewal of ${shortDay(day)} ${stands}`,
    paragraphs: [
      `The renewal of ${theirs} on ${longDay(day)} ${stands}: ${priceWords(plan.priceMinor, plan.interval, currency, place)}.`,
      mandateMinor !== null && today <= lastTry
        ? `Your bank is asked again ${today < lastTry ? `each day until ${shortDay(lastTry)}` : 'today, for the last time'}, so it may still go through by itself. You can also pay it now ${where}`
        : `You can pay it now ${where}`,
      `If it is still not paid on ${longDay(pause)}, tracking pauses, and reports and alerts with it. Your data is kept for ${KEEP_DAYS} days after that.`,
    ],
    button: payButton(plan),
  };
}
