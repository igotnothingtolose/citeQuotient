/**
 * Billing's calendar. Our books are kept in India, so a billing day starts at midnight there wherever the
 * customer is: a period, an invoice's date and its financial year are all told by it. India has no
 * daylight saving time, so its offset is a constant.
 */

export const BILLING_TIME_ZONE = 'Asia/Kolkata';
const OFFSET_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;

/** A calendar day, `YYYY-MM-DD`. */
export type Day = string;

/** The billing day a moment falls on. */
export const dayOf = (at: Date): Day => new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 10);

/** The moment a billing day starts. */
export const startOfDay = (day: Day): Date => new Date(Date.parse(`${day}T00:00:00Z`) - OFFSET_MS);

export const addDays = (day: Day, days: number): Day =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** How many days lie from one day to another. */
export const daysBetween = (from: Day, to: Day): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * The same day some months later. A subscription that began on the 31st renews on the last day of a
 * shorter month and on the 31st again after it, so the day it began on is kept apart (`anchor`).
 */
export function addMonths(day: Day, months: number, anchor = Number(day.slice(8, 10))): Day {
  const [year = 0, month = 1] = day.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(anchor, last)))
    .toISOString()
    .slice(0, 10);
}

export const INTERVALS = ['month', 'year'] as const;
export type Interval = (typeof INTERVALS)[number];

const MONTHS: Readonly<Record<Interval, number>> = { month: 1, year: 12 };

/** A period of a subscription: from the start of one billing day to the start of another. */
export interface Period {
  readonly start: Date;
  /** The first moment after it, when the next one starts. */
  readonly end: Date;
}

/** The period that starts on a day. */
export function periodFrom(day: Day, interval: Interval, anchor?: number): Period {
  return { start: startOfDay(day), end: startOfDay(addMonths(day, MONTHS[interval], anchor)) };
}

/** The last day of a period: "Access until 20 Dec" for one that renews on the 21st. */
export const lastDayOf = (period: Pick<Period, 'end'>): Day => addDays(dayOf(period.end), -1);

/** India's financial year, April to March, that a day falls in: "2026-27". */
export function financialYear(day: Day): string {
  const [year = 0, month = 1] = day.split('-').map(Number);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "21 Dec". */
export function shortDay(day: Day): string {
  const [, month = 1, date = 1] = day.split('-').map(Number);
  return `${date} ${MONTH_NAMES[month - 1]}`;
}

/** "21 Dec 2026". */
export const longDay = (day: Day): string => `${shortDay(day)} ${day.slice(0, 4)}`;

const MONTH_AND_YEAR = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** "December 2026", for "2026-12". */
export const monthName = (month: string): string => MONTH_AND_YEAR.format(new Date(`${month}-01T00:00:00Z`));

/** "21 Nov – 20 Dec 2026", with both years when it spans two: "21 Dec 2026 – 20 Jan 2027". */
export function periodWords(period: Period): string {
  const [from, to] = [dayOf(period.start), lastDayOf(period)];
  return `${from.slice(0, 4) === to.slice(0, 4) ? shortDay(from) : longDay(from)} – ${longDay(to)}`;
}
