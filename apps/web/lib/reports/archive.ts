import { dueAt, type RecipientPause } from '@cq/core';
import { plural } from '@cq/audit';
import {
  REPORT_FAILURES,
  SUMMARY_PROBLEMS,
  reportTitle,
  type ReportFailure,
  type ReportSummary,
} from '@cq/reports';
import type { Delivery, Recipient, ReportLine } from './reads';
import { sendDayWords } from './schedule';

/*
 * The Reports page's words (step 13 section 4.5; F6-06, F6-11, F6-14): where each report stands, whom it
 * reached and why it did not reach somebody. What nobody knows is said, never shown as a zero (SP-35).
 */

export interface Pill {
  readonly tone: 'p-info' | 'p-up' | 'p-down' | 'p-bad' | 'p-dash';
  readonly text: string;
}

/** Words with a time in them, which the page shows on its reader's own clock. */
export interface Moment {
  readonly before: string;
  readonly at: string | null;
  readonly after: string | null;
}

const words = (before: string, at: string | null = null, after: string | null = null): Moment => ({
  before,
  at,
  after,
});

/** A report's name, once it is made or before. */
export const nameOf = (line: Pick<ReportLine, 'title' | 'kind' | 'period_from'>): string =>
  line.title ?? reportTitle({ kind: line.kind, from: line.period_from });

export const failureWords = (failure: string | null): string =>
  REPORT_FAILURES[
    failure !== null && Object.hasOwn(REPORT_FAILURES, failure) ? (failure as ReportFailure) : 'went_wrong'
  ];

/** How far a report got with each address, however often it was sent there. */
interface Reach {
  readonly reached: number;
  readonly waiting: number;
  /** Addresses it was meant for: those taken off the list before it was due are not among them. */
  readonly of: number;
}

const reached = (each: Delivery): boolean => each.state === 'sent' && each.bounced_at === null;

function reachOf(deliveries: readonly Delivery[]): Reach {
  const byAddress = new Map<string, Delivery[]>();
  for (const each of deliveries)
    if (each.state !== 'cancelled') byAddress.set(each.email, [...(byAddress.get(each.email) ?? []), each]);
  const addresses = [...byAddress.values()];
  const got = addresses.filter((all) => all.some(reached));
  return {
    reached: got.length,
    waiting: addresses.filter((all) => !all.some(reached) && all.some((each) => each.state === 'due')).length,
    of: addresses.length,
  };
}

/** Where a report stands, in a word or two. */
export function reportPill(
  line: Pick<ReportLine, 'state'>,
  deliveries: readonly Delivery[],
  now: Date,
): Pill {
  switch (line.state) {
    case 'preparing':
      return { tone: 'p-info', text: 'Being made' };
    case 'held':
      return { tone: 'p-info', text: 'Awaiting approval' };
    case 'failed':
      return { tone: 'p-bad', text: 'Not made' };
    case 'discarded':
      return { tone: 'p-dash', text: 'Discarded' };
    case 'released': {
      const reach = reachOf(deliveries);
      if (reach.of === 0) return { tone: 'p-dash', text: 'Not emailed' };
      const some = `Sent to ${reach.reached} of ${reach.of}`;
      if (reach.waiting > 0) {
        if (reach.reached > 0) return { tone: 'p-info', text: some };
        const later = deliveries.every(
          (each) => each.state !== 'due' || Date.parse(each.due_at) > now.getTime(),
        );
        return { tone: 'p-info', text: later ? 'Approved' : 'Being sent' };
      }
      if (reach.reached === reach.of) return { tone: 'p-up', text: 'Sent' };
      return reach.reached > 0 ? { tone: 'p-down', text: some } : { tone: 'p-bad', text: 'Not sent' };
    }
  }
}

const earliest = (times: readonly (string | null)[]): string | null =>
  times.filter((time) => time !== null).sort()[0] ?? null;

/** The line under a report's name: when it was made or went out, and what holds it up. */
export function reportMoment(line: ReportLine, deliveries: readonly Delivery[], now: Date): Moment {
  switch (line.state) {
    case 'preparing':
      return words('Its numbers are being frozen and its summary written');
    case 'failed':
      return words(failureWords(line.failure));
    case 'discarded':
      return words('Nobody got it');
    case 'held':
      return words(
        'Generated',
        line.made_at,
        line.hold ? 'held for approval' : 'held, because nobody was on the list',
      );
    case 'released': {
      const wanted = deliveries.filter((each) => each.state !== 'cancelled');
      const sent = earliest(wanted.map((each) => each.sent_at));
      if (sent !== null) return words('Sent', sent);
      const due = earliest(wanted.map((each) => (each.state === 'due' ? each.due_at : null)));
      if (due !== null)
        return Date.parse(due) > now.getTime()
          ? words('Goes out', due)
          : words('Approved', line.released_at, 'on its way');
      return words(
        'Approved',
        line.released_at,
        wanted[0]?.failure ? `not sent: ${wanted[0].failure}` : 'nobody was on the list',
      );
    }
  }
}

/** Every opening of its emails; null when none has gone out. Mail programs say so, and not all do (S13-22). */
export const opensOf = (deliveries: readonly Delivery[]): number | null => {
  const sent = deliveries.filter((each) => each.state === 'sent');
  return sent.length === 0 ? null : sent.reduce((sum, each) => sum + each.opens, 0);
};

/** One email of a report, as the archive's list of them says it. */
export interface EmailLine {
  readonly id: string;
  /** "Meera Kulkarni (meera@corvana.com)". */
  readonly to: string;
  readonly moment: Moment;
}

/** What became of one email: when it went, and all that the mail service has told us since. */
function emailMoment(each: Delivery, monthly: boolean): Moment {
  const again = each.round > 1 ? ' again' : '';
  switch (each.state) {
    case 'due':
      return words(`Due${again}`, each.due_at);
    case 'cancelled':
      return words('Not sent: the address was off the list, or paused, before it was due');
    case 'failed':
      return words(`Not sent${again}: ${each.failure ?? 'the mail service refused it'}`);
    case 'sent': {
      const became =
        each.bounced_at !== null
          ? 'it came back'
          : each.complained_at !== null
            ? 'marked as spam'
            : each.opens > 0
              ? `opened ${plural(each.opens, 'time')}`
              : each.delivered_at !== null
                ? 'delivered'
                : null;
      const without = monthly && !each.with_pdf ? 'without the PDF, which could not be printed' : null;
      return words(
        `Sent${again}`,
        each.sent_at,
        [became, without].filter((part) => part !== null).join(', ') || null,
      );
    }
  }
}

export const emailLines = (line: Pick<ReportLine, 'kind'>, deliveries: readonly Delivery[]): EmailLine[] =>
  deliveries.map((each) => ({
    id: each.id,
    to: each.name ? `${each.name} (${each.email})` : each.email,
    moment: emailMoment(each, line.kind === 'monthly'),
  }));

/** "310 KB", "1.4 MB". */
export const fileSize = (bytes: number): string =>
  bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

// A draft that waits for approval ------------------------------------------------------------------

/** What its summary went through (F6-08, F6-09), for the person who approves it. */
export const summaryWords = (summary: ReportSummary | null): string =>
  summary?.by === 'model'
    ? 'The narrative passed both checks: every number and quoted phrase matches the frozen snapshot.'
    : `Its summary was put together from the frozen numbers${
        summary?.instead ? `, not by AI. ${SUMMARY_PROBLEMS[summary.instead]}` : '.'
      }`;

/** Whom it goes to, and when, once somebody approves it. */
export function approvalWords(
  line: Pick<ReportLine, 'send_on'>,
  recipients: readonly Pick<Recipient, 'paused' | 'time_zone'>[],
  now: Date,
): string {
  const active = recipients.filter((each) => each.paused === null);
  if (active.length === 0)
    return 'Nobody on the list gets reports yet. Add a recipient first, or approve it to open its link alone.';
  const whom = active.length === 1 ? 'its recipient' : `its ${active.length} recipients`;
  const { send_on: day } = line;
  const early = day !== null && active.some((each) => dueAt(day, each.time_zone) > now);
  return early
    ? `Once approved it goes to ${whom} on ${sendDayWords(day, now)}, at 9:00 on their own clock.`
    : `Once approved it goes to ${whom} at once.`;
}

// Recipients ---------------------------------------------------------------------------------------

/** Why an address gets nothing any more, and what can be done about it (F6-14). */
export const PAUSE_WORDS: Readonly<Record<RecipientPause, { readonly pill: string; readonly text: string }>> =
  {
    bounced: {
      pill: 'Bounced',
      text: 'Emails to this address came back, so none are sent to it.',
    },
    complained: {
      pill: 'Marked as spam',
      text: 'Somebody there marked a report as spam, so no more are sent to it.',
    },
    unsubscribed: {
      pill: 'Unsubscribed',
      text: 'They stopped these emails. Only they can start them again, with the link in any of them.',
    },
  };
