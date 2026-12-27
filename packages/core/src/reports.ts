/**
 * Client reports: their vocabulary, and when they are due (step 13; F6). The database, the worker, the
 * screens and the report itself read them from here. Days are `YYYY-MM-DD`; a period is measured in UTC
 * days, as checks are, and only the send time is anybody's local time.
 */

/** The full report of a calendar month, and the one-screen summary of a week (F6-03). */
export const REPORT_KINDS = ['monthly', 'weekly'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const REPORT_KIND_LABELS: Readonly<Record<ReportKind, string>> = {
  monthly: 'Monthly report',
  weekly: 'Weekly summary',
};

/** The days a report can go out on (F6-06). A working day is Monday to Friday; holidays are not known. */
export const REPORT_SEND_DAYS = ['first_of_month', 'second_working_day', 'monday', 'friday'] as const;
export type ReportSendDay = (typeof REPORT_SEND_DAYS)[number];

export const SEND_DAYS_OF: Readonly<Record<ReportKind, readonly ReportSendDay[]>> = {
  monthly: ['first_of_month', 'second_working_day'],
  weekly: ['monday', 'friday'],
};

export const SEND_DAY_LABELS: Readonly<Record<ReportSendDay, string>> = {
  first_of_month: '1st of each month',
  second_working_day: '2nd working day of each month',
  monday: 'Mondays',
  friday: 'Fridays',
};

/** Reports go out at this hour in each recipient's own time zone (F6-06, F6-14). */
export const REPORT_SEND_HOUR = 9;

/** A report is made this long before the first of its recipients is due it. */
export const REPORT_LEAD_HOURS = 2;

/**
 * Where a report is:
 * - `preparing`: its numbers are being frozen and its summary written;
 * - `held`: it waits for someone at the agency to approve it (F6-06);
 * - `released`: it goes to each recipient when due, and its link is live;
 * - `discarded`: someone at the agency decided not to send it;
 * - `failed`: it could not be made.
 */
export const REPORT_STATES = ['preparing', 'held', 'released', 'discarded', 'failed'] as const;
export type ReportState = (typeof REPORT_STATES)[number];

/** Why a report was made: its schedule came round, or somebody pressed "Generate now". */
export const REPORT_TRIGGERS = ['schedule', 'person'] as const;
export type ReportTrigger = (typeof REPORT_TRIGGERS)[number];

/** One recipient's email of one report: waiting for its time, sent, given up on, or no longer wanted. */
export const DELIVERY_STATES = ['due', 'sent', 'failed', 'cancelled'] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

/** Why nothing is sent to an address any more (F6-14). */
export const RECIPIENT_PAUSES = ['bounced', 'complained', 'unsubscribed'] as const;
export type RecipientPause = (typeof RECIPIENT_PAUSES)[number];

/**
 * What the mail service tells us became of an email after it took it: a report's (F6-11, F6-14), or one about
 * a plan (step 15).
 */
export const EMAIL_EVENT_KINDS = ['delivered', 'opened', 'bounced', 'complained', 'failed'] as const;
export type EmailEventKind = (typeof EMAIL_EVENT_KINDS)[number];

/** One of those, as the pingback service hands it to the worker. */
export interface EmailEvent {
  readonly kind: EmailEventKind;
  /** The delivery or the notice it is about, from the tag its email was sent with. */
  readonly delivery: string;
  /** When it happened: ISO 8601 in UTC. */
  readonly at: string;
  /** What the receiving server said, cut short and without the address. */
  readonly detail: string | null;
}

/** The tag those emails carry, so that their events come back with our own id. */
export const DELIVERY_TAG = 'delivery';

/** The addresses one project's reports go to at most. */
export const REPORT_MAX_RECIPIENTS = 20;

/**
 * What an agency's comment can stand beside (F6-14): the report as a whole, or one of its numbers. The
 * numbers themselves never change.
 */
export const REPORT_COMMENT_PLACES = [
  'report',
  'share_of_voice',
  'mention_rate',
  'average_position',
  'citation_rate',
] as const;
export type ReportCommentPlace = (typeof REPORT_COMMENT_PLACES)[number];

/** The most characters of a comment: a few sentences, so that its page still fits. */
export const REPORT_COMMENT_MAX = 400;

/** What a link opens: one frozen report, or the client's live view (F6-10, F6-12). */
export const CLIENT_LINK_KINDS = ['report', 'view'] as const;
export type ClientLinkKind = (typeof CLIENT_LINK_KINDS)[number];

/** The parts of the live client view the agency chooses from (F6-12), in the order they are shown. */
export const VIEW_SECTIONS = ['tiles', 'trend', 'prompts', 'perception', 'matrix', 'fixes'] as const;
export type ViewSection = (typeof VIEW_SECTIONS)[number];

export const VIEW_SECTION_LABELS: Readonly<Record<ViewSection, string>> = {
  tiles: 'Four metric tiles with verdicts in words',
  trend: 'Weekly trend',
  prompts: 'Prompt table',
  perception: 'How AI describes each brand',
  matrix: 'Who wins each question',
  fixes: 'Fix list progress',
};

/** Shown on a new link until the agency chooses: F6-12's own example. */
export const DEFAULT_VIEW_SECTIONS: readonly ViewSection[] = ['tiles', 'trend', 'prompts'];

/** A passcode's length; it is stored hashed and never shown again. */
export const PASSCODE_MIN = 4;
export const PASSCODE_MAX = 64;

/** What writing one report's summary is expected to cost, in millionths of a US dollar (F6-07). */
export const REPORT_NARRATIVE_MICROS = 10_000;

// Links -------------------------------------------------------------------------------------------

/**
 * An agency's name as the first part of its links' path (F6-02): "Northlight Digital" gives
 * `northlight-digital`. A name with no Latin letters or digits gives `agency`.
 */
export function agencyPath(name: string): string {
  const path = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');
  return path || 'agency';
}

const linkPath = (start: string, agency: string, token: string): string =>
  `/${start}/${encodeURIComponent(agency)}/${encodeURIComponent(token)}`;

/** Where a client opens one report, without signing in; the PDF service prints it. */
export const reportLinkPath = (agency: string, token: string): string => linkPath('r', agency, token);

/** Where a client opens its live view. */
export const liveViewPath = (agency: string, token: string): string => linkPath('live', agency, token);

/** Where a recipient stops the emails of one project's reports. */
export const unsubscribePath = (token: string): string => `/u/${encodeURIComponent(token)}`;

/** What a mail app's own unsubscribe button calls (RFC 8058). */
export const oneClickUnsubscribePath = (token: string): string => `${unsubscribePath(token)}/one-click`;

// Periods -----------------------------------------------------------------------------------------

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The start of a day in UTC. */
export const dayStart = (day: string): Date => new Date(`${day}T00:00:00Z`);

/** The UTC day a time falls on. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

export const addDays = (day: string, days: number): string =>
  utcDay(new Date(dayStart(day).getTime() + days * DAY_MS));

/** 0 for Monday. */
const weekday = (day: string): number => (dayStart(day).getUTCDay() + 6) % 7;

/** What a report covers: a calendar month, or a week from Monday to Sunday. */
export interface ReportPeriod {
  readonly kind: ReportKind;
  readonly from: string;
  /** The day after its last. */
  readonly to: string;
}

/** The month or week a day falls in. */
export function periodHolding(kind: ReportKind, day: string): ReportPeriod {
  if (kind === 'weekly') {
    const from = addDays(day, -weekday(day));
    return { kind, from, to: addDays(from, 7) };
  }
  const from = `${day.slice(0, 7)}-01`;
  // The 1st plus 31 days is always in the next month.
  return { kind, from, to: `${addDays(from, 31).slice(0, 7)}-01` };
}

/** The month or week before. */
export const previousPeriod = (period: ReportPeriod): ReportPeriod =>
  periodHolding(period.kind, addDays(period.from, -1));

/** Its last day. */
export const lastDay = (period: Pick<ReportPeriod, 'to'>): string => addDays(period.to, -1);

/** The Mondays of the weeks with a day in the period, oldest first. */
export function weeksOf(period: Pick<ReportPeriod, 'from' | 'to'>): string[] {
  const weeks: string[] = [];
  for (let week = addDays(period.from, -weekday(period.from)); week < period.to; week = addDays(week, 7))
    weeks.push(week);
  return weeks;
}

// The schedule ------------------------------------------------------------------------------------

/** Whether a schedule sends on this day. */
export function isSendDay(on: ReportSendDay, day: string): boolean {
  switch (on) {
    case 'first_of_month':
      return day.endsWith('-01');
    case 'second_working_day': {
      if (weekday(day) > 4) return false;
      const first = `${day.slice(0, 7)}-01`;
      let working = 0;
      for (let each = first; each <= day; each = addDays(each, 1)) if (weekday(each) <= 4) working += 1;
      return working === 2;
    }
    case 'monday':
      return weekday(day) === 0;
    case 'friday':
      return weekday(day) === 4;
  }
}

/** The first day on or after this one that a schedule sends on. */
export function nextSendDay(on: ReportSendDay, from: string): string {
  for (let day = from; ; day = addDays(day, 1)) if (isSendDay(on, day)) return day;
}

/**
 * What the report sent on a day covers: the month before, or on a Monday the week that ended the day
 * before. A Friday's covers its own week once that week's checks are all in, and the week before while
 * they are not, unless that one has been reported: so each Friday has a report and no week has two.
 */
export function periodSentOn(
  on: ReportSendDay,
  day: string,
  friday: { readonly thisWeekIn: boolean; readonly lastWeekReported: boolean } = {
    thisWeekIn: false,
    lastWeekReported: false,
  },
): ReportPeriod {
  if (on === 'first_of_month' || on === 'second_working_day')
    return previousPeriod(periodHolding('monthly', day));
  const week = periodHolding('weekly', day);
  if (on === 'friday' && (friday.thisWeekIn || friday.lastWeekReported)) return week;
  return previousPeriod(week);
}

/** Whether a name is a time zone this code can send in: an IANA name such as `Asia/Kolkata`. */
export function isTimeZone(zone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** How far a zone's clocks are ahead of UTC at a moment. */
function offsetMs(at: Date, zone: string): number {
  const parts = new Map(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(at)
      .map((part) => [part.type, Number(part.value)]),
  );
  const part = (type: Intl.DateTimeFormatPartTypes): number => parts.get(type) ?? 0;
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** The moment a zone's clocks show this hour on this day. */
export function zonedTime(day: string, hour: number, zone: string): Date {
  const wall = dayStart(day).getTime() + hour * HOUR_MS;
  // Read twice, because the first guess can fall on the other side of a change of clocks.
  const guess = wall - offsetMs(new Date(wall), zone);
  return new Date(wall - offsetMs(new Date(guess), zone));
}

/** When a recipient is due a report sent on this day: 9:00 on their clock (F6-06). */
export const dueAt = (day: string, zone: string): Date => zonedTime(day, REPORT_SEND_HOUR, zone);

/**
 * When to make a report: two hours before the first of its recipients is due it, but never before its
 * period is over. Where 9:00 comes before that, as in Auckland on the 1st, it goes out once it is made.
 * A Friday's report of its own week does not wait for the Sunday.
 */
export function prepareAt(day: string, zones: readonly string[], period: ReportPeriod): Date {
  const first = Math.min(...zones.map((zone) => dueAt(day, zone).getTime()));
  const early = first - REPORT_LEAD_HOURS * HOUR_MS;
  return new Date(period.to > day ? early : Math.max(early, dayStart(period.to).getTime()));
}
