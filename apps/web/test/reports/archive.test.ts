import { REPORT_FAILURES, SUMMARY_PROBLEMS, type SummaryProblem } from '@cq/reports';
import { describe, expect, it } from 'vitest';
import {
  approvalWords,
  emailLines,
  failureWords,
  fileSize,
  nameOf,
  opensOf,
  reportMoment,
  reportPill,
  summaryWords,
} from '../../lib/reports/archive';
import { DELIVERY, LINE, RECIPIENT } from './rows';

/* The archive's words (step 13 section 4.5; F6-06, F6-11, F6-14): where a report stands and whom it reached. */

const NOW = new Date('2026-12-01T03:00:00Z');
const at = (iso: string) => ({ before: 'Sent', at: iso, after: null });

describe('a report on its way to its readers', () => {
  it('is named by its title once it is made, and by its period before', () => {
    expect(nameOf(LINE)).toBe('November 2026 report');
    expect(nameOf({ ...LINE, title: null })).toBe('November 2026 report');
    expect(nameOf({ title: null, kind: 'weekly', period_from: '2026-11-30' })).toBe(
      'Weekly summary · week of 30 Nov',
    );
  });

  it('says that it is being made, waits, could not be made or was set aside', () => {
    const line = { ...LINE, released_at: null };
    expect(reportPill({ state: 'preparing' }, [], NOW)).toEqual({ tone: 'p-info', text: 'Being made' });
    expect(reportPill({ state: 'held' }, [], NOW)).toEqual({ tone: 'p-info', text: 'Awaiting approval' });
    expect(reportPill({ state: 'failed' }, [], NOW)).toEqual({ tone: 'p-bad', text: 'Not made' });
    expect(reportPill({ state: 'discarded' }, [], NOW)).toEqual({ tone: 'p-dash', text: 'Discarded' });
    expect(reportMoment({ ...line, state: 'held' }, [], NOW)).toEqual({
      before: 'Generated',
      at: LINE.made_at,
      after: 'held for approval',
    });
    // A schedule without approval holds one anyway while there is nobody to send it to.
    expect(reportMoment({ ...line, state: 'held', hold: false }, [], NOW).after).toBe(
      'held, because nobody was on the list',
    );
    expect(reportMoment({ ...line, state: 'failed', failure: 'no_answers' }, [], NOW)).toEqual({
      before: REPORT_FAILURES.no_answers,
      at: null,
      after: null,
    });
    // Words for a reason this version does not know, or one that is no key of its own.
    expect(failureWords('something_newer')).toBe(REPORT_FAILURES.went_wrong);
    expect(failureWords('toString')).toBe(REPORT_FAILURES.went_wrong);
    expect(failureWords(null)).toBe(REPORT_FAILURES.went_wrong);
  });

  it('is approved until its first reader’s 9:00, being sent then, and sent when all have it', () => {
    const due = { ...DELIVERY, state: 'due', sent_at: null, delivered_at: null, opens: 0 } as const;
    const early = [
      { ...due, due_at: '2026-12-01T03:30:00Z' },
      { ...due, email: 'tom@corvana.example', due_at: '2026-12-01T09:00:00Z' },
    ];
    expect(reportPill(LINE, early, NOW)).toEqual({ tone: 'p-info', text: 'Approved' });
    expect(reportMoment(LINE, early, NOW)).toEqual({
      before: 'Goes out',
      at: '2026-12-01T03:30:00Z',
      after: null,
    });

    const nine = new Date('2026-12-01T03:30:10Z');
    expect(reportPill(LINE, early, nine)).toEqual({ tone: 'p-info', text: 'Being sent' });
    expect(reportMoment(LINE, early, nine)).toEqual({
      before: 'Approved',
      at: LINE.released_at,
      after: 'on its way',
    });

    const first = [DELIVERY, early[1]!];
    expect(reportPill(LINE, first, nine)).toEqual({ tone: 'p-info', text: 'Sent to 1 of 2' });
    expect(reportMoment(LINE, first, nine)).toEqual(at(DELIVERY.sent_at!));

    const both = [DELIVERY, { ...DELIVERY, email: 'tom@corvana.example', sent_at: '2026-12-01T09:00:05Z' }];
    expect(reportPill(LINE, both, new Date('2026-12-02T00:00:00Z'))).toEqual({ tone: 'p-up', text: 'Sent' });
    // The first sending, whatever order they are in.
    expect(reportMoment(LINE, [...both].reverse(), nine)).toEqual(at(DELIVERY.sent_at!));
  });

  it('counts whom it reached, not how often it was sent (F6-11)', () => {
    const bounced = { ...DELIVERY, email: 'tom@corvana.example', bounced_at: '2026-12-01T09:00:20Z' };
    expect(reportPill(LINE, [DELIVERY, bounced], NOW)).toEqual({ tone: 'p-down', text: 'Sent to 1 of 2' });
    expect(reportPill(LINE, [bounced], NOW)).toEqual({ tone: 'p-bad', text: 'Not sent' });
    // Sent again to the same two, and the address works now.
    const again = [DELIVERY, bounced, { ...DELIVERY, round: 2 }, { ...bounced, round: 2, bounced_at: null }];
    expect(reportPill(LINE, again, NOW)).toEqual({ tone: 'p-up', text: 'Sent' });
  });

  it('says that nobody was emailed, or why the emails did not go', () => {
    expect(reportPill(LINE, [], NOW)).toEqual({ tone: 'p-dash', text: 'Not emailed' });
    expect(reportMoment(LINE, [], NOW)).toEqual({
      before: 'Approved',
      at: LINE.released_at,
      after: 'nobody was on the list',
    });
    // Everybody it was meant for was taken off the list before it was due.
    const cancelled = { ...DELIVERY, state: 'cancelled', sent_at: null } as const;
    expect(reportPill(LINE, [cancelled], NOW)).toEqual({ tone: 'p-dash', text: 'Not emailed' });
    const failed = { ...DELIVERY, state: 'failed', sent_at: null, failure: 'email is not set up' } as const;
    expect(reportPill(LINE, [failed], NOW)).toEqual({ tone: 'p-bad', text: 'Not sent' });
    expect(reportMoment(LINE, [failed], NOW).after).toBe('not sent: email is not set up');
  });

  it('counts opens over every email of it, and says when there was none to open (SP-35)', () => {
    expect(opensOf([DELIVERY, { ...DELIVERY, round: 2, opens: 2 }])).toBe(5);
    expect(opensOf([{ ...DELIVERY, opens: 0 }])).toBe(0);
    expect(opensOf([])).toBeNull();
    expect(opensOf([{ ...DELIVERY, state: 'due', sent_at: null, opens: 0 }])).toBeNull();
  });
});

describe('each email of a report (F6-11, F6-14)', () => {
  const told = (over: Partial<typeof DELIVERY>, kind: 'monthly' | 'weekly' = 'monthly') => {
    const [line] = emailLines({ kind }, [{ ...DELIVERY, ...over }]);
    const { before, at: when, after } = line!.moment;
    return `${before}${when === null ? '' : ` ${when.slice(0, 10)}`}${after === null ? '' : ` · ${after}`}`;
  };

  it('is to a person by name, where there is one', () => {
    expect(emailLines(LINE, [DELIVERY])[0]?.to).toBe('Meera Kulkarni (meera@corvana.example)');
    expect(emailLines(LINE, [{ ...DELIVERY, name: null }])[0]?.to).toBe('meera@corvana.example');
  });

  it('says what became of it, the most telling thing first', () => {
    expect(told({})).toBe('Sent 2026-12-01 · opened 3 times');
    expect(told({ opens: 1 })).toBe('Sent 2026-12-01 · opened 1 time');
    expect(told({ opens: 0 })).toBe('Sent 2026-12-01 · delivered');
    // The mail service has said nothing yet, so neither do we.
    expect(told({ opens: 0, delivered_at: null })).toBe('Sent 2026-12-01');
    expect(told({ bounced_at: '2026-12-01T03:31:00Z' })).toBe('Sent 2026-12-01 · it came back');
    expect(told({ complained_at: '2026-12-02T03:31:00Z' })).toBe('Sent 2026-12-01 · marked as spam');
    expect(told({ round: 2, opens: 0 })).toBe('Sent again 2026-12-01 · delivered');
    expect(told({ state: 'due', sent_at: null })).toBe('Due 2026-12-01');
    expect(told({ state: 'failed', sent_at: null, failure: 'the service refused it' })).toBe(
      'Not sent: the service refused it',
    );
    expect(told({ state: 'cancelled', sent_at: null })).toBe(
      'Not sent: the address was off the list, or paused, before it was due',
    );
  });

  it('says when a monthly report went without its PDF, which a weekly one never has', () => {
    expect(told({ with_pdf: false, opens: 0 })).toBe(
      'Sent 2026-12-01 · delivered, without the PDF, which could not be printed',
    );
    expect(told({ with_pdf: false, opens: 0 }, 'weekly')).toBe('Sent 2026-12-01 · delivered');
  });

  it('writes the size of a file as people do', () => {
    expect(fileSize(312_400)).toBe('312 KB');
    expect(fileSize(1_440_000)).toBe('1.4 MB');
    expect(fileSize(120)).toBe('1 KB');
  });
});

describe('a draft that waits for approval (F6-06, F6-08, F6-09)', () => {
  it('says how its summary was made: by AI and checked, or from the numbers and why', () => {
    expect(summaryWords({ ...LINE.summary!, by: 'model', instead: null })).toBe(
      'The narrative passed both checks: every number and quoted phrase matches the frozen snapshot.',
    );
    expect(summaryWords({ ...LINE.summary!, by: 'template', instead: null })).toBe(
      'Its summary was put together from the frozen numbers.',
    );
    for (const instead of Object.keys(SUMMARY_PROBLEMS) as SummaryProblem[])
      expect(summaryWords({ ...LINE.summary!, by: 'template', instead })).toBe(
        `Its summary was put together from the frozen numbers, not by AI. ${SUMMARY_PROBLEMS[instead]}`,
      );
  });

  it('says whom it goes to and when, before anybody approves it', () => {
    const paused = { ...RECIPIENT, paused: 'bounced' } as const;
    const london = { ...RECIPIENT, time_zone: 'Europe/London' };
    const scheduled = { send_on: '2026-12-01' };
    expect(approvalWords(scheduled, [RECIPIENT, london, paused], NOW)).toBe(
      'Once approved it goes to its 2 recipients on Tue 1 Dec, at 9:00 on their own clock.',
    );
    // 9:00 has passed in India and not in London; then in both.
    expect(approvalWords(scheduled, [RECIPIENT], new Date('2026-12-01T03:30:00Z'))).toBe(
      'Once approved it goes to its recipient at once.',
    );
    expect(approvalWords(scheduled, [RECIPIENT, london], new Date('2026-12-01T03:30:00Z'))).toContain(
      'at 9:00 on their own clock',
    );
    // One a person asked for has no day to wait for.
    expect(approvalWords({ send_on: null }, [RECIPIENT, london], NOW)).toBe(
      'Once approved it goes to its 2 recipients at once.',
    );
    expect(approvalWords(scheduled, [paused], NOW)).toBe(
      'Nobody on the list gets reports yet. Add a recipient first, or approve it to open its link alone.',
    );
  });
});
