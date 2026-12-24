import { dueAt } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { parseReportsQuery, reportsHref } from '../../lib/reports/address';
import { nextSend, periodOptions, readPeriod, sendDayWords } from '../../lib/reports/schedule';
import { timeZones, zoneWords } from '../../lib/reports/time-zones';

/* When reports go out, what they cover, and their readers' clocks (step 13 section 4.3; F6-06). */

describe('the Reports page’s address', () => {
  it('opens on the schedule, and on it for anything malformed', () => {
    expect(parseReportsQuery({})).toEqual({ tab: 'schedule', report: null, page: 1 });
    expect(parseReportsQuery({ tab: 'nonsense', page: '3', report: 'x' })).toEqual({
      tab: 'schedule',
      report: null,
      page: 1,
    });
    for (const page of ['0', '-1', '1.5', 'x', '1000'])
      expect(parseReportsQuery({ tab: 'sent', page }).page, page).toBe(1);
  });

  it('keeps a report for the tabs that show one, and a page for the archive', () => {
    const report = '6f1c2a3b-0000-4000-8000-0000000000AA';
    expect(parseReportsQuery({ tab: 'monthly', report, page: '2' })).toEqual({
      tab: 'monthly',
      report: report.toLowerCase(),
      page: 1,
    });
    expect(parseReportsQuery({ tab: 'sent', report, page: '2' })).toEqual({
      tab: 'sent',
      report: null,
      page: 2,
    });
    expect(parseReportsQuery({ tab: 'weekly', report: 'x' }).report).toBeNull();
  });

  it('leaves out what is as it opens', () => {
    expect(reportsHref('/w/a/projects/b')).toBe('/w/a/projects/b/reports');
    expect(reportsHref('/w/a/projects/b', { tab: 'sent', page: 1 })).toBe('/w/a/projects/b/reports?tab=sent');
    expect(reportsHref('/w/a/projects/b', { tab: 'sent', page: 3 })).toBe(
      '/w/a/projects/b/reports?tab=sent&page=3',
    );
    expect(reportsHref('/w/a/projects/b', { tab: 'weekly', report: 'r' })).toBe(
      '/w/a/projects/b/reports?tab=weekly&report=r',
    );
  });
});

describe('the next report of a schedule', () => {
  const thursday = new Date('2026-12-24T10:00:00Z');

  it('names its day and what it covers', () => {
    expect(nextSend('first_of_month', 'IN', thursday)).toBe('Next: Fri 1 Jan 2027, covering December 2026.');
    expect(nextSend('second_working_day', 'IN', thursday)).toBe(
      'Next: Mon 4 Jan 2027, covering December 2026.',
    );
    expect(nextSend('monday', 'IN', thursday)).toBe('Next: Mon 28 Dec, covering 21 to 27 Dec 2026.');
  });

  it('does not say which week a Friday covers, because that depends on that week’s checks (S13-01)', () => {
    expect(nextSend('friday', 'IN', thursday)).toBe(
      'Next: Fri 25 Dec, covering its own week once that week’s checks are in, or else the week before.',
    );
  });

  it('is today’s until 9:00 in the project’s market, and the one after from then on', () => {
    const nine = dueAt('2026-12-28', 'Asia/Kolkata');
    expect(nextSend('monday', 'IN', new Date(nine.getTime() - 1))).toMatch(/^Next: Mon 28 Dec,/);
    expect(nextSend('monday', 'IN', nine)).toMatch(/^Next: Mon 4 Jan 2027,/);
    // At that moment it is still Sunday night in New York.
    expect(nextSend('monday', 'US', nine)).toMatch(/^Next: Mon 28 Dec,/);
  });

  it('writes a day with three letters for every month, and its year when it is another', () => {
    expect(sendDayWords('2026-09-14', new Date('2026-09-10T00:00:00Z'))).toBe('Mon 14 Sep');
    expect(sendDayWords('2027-01-01', thursday)).toBe('Fri 1 Jan 2027');
  });
});

describe('what “Generate now” can report on', () => {
  const now = new Date('2026-12-24T10:00:00Z');

  it('offers the months and weeks that touch a week with numbers, the running ones marked', () => {
    const options = periodOptions(['2026-12-21', '2026-12-07', '2026-11-30'], now);
    expect(options.monthly).toEqual([
      { value: 'monthly:2026-12-01', label: 'December 2026 so far', soFar: true },
      // The week of 30 November began in it.
      { value: 'monthly:2026-11-01', label: 'November 2026', soFar: false },
    ]);
    expect(options.weekly).toEqual([
      { value: 'weekly:2026-12-21', label: '21 to 27 Dec 2026 so far', soFar: true },
      { value: 'weekly:2026-12-07', label: '7 to 13 Dec 2026', soFar: false },
      { value: 'weekly:2026-11-30', label: '30 Nov to 6 Dec 2026', soFar: false },
    ]);
  });

  it('offers nothing before the first numbers', () => {
    expect(periodOptions([], now)).toEqual({ monthly: [], weekly: [] });
  });

  it('goes back a year of months and eight weeks', () => {
    const mondays = Array.from({ length: 70 }, (_, at) =>
      new Date(Date.UTC(2026, 11, 21) - at * 7 * 86_400_000).toISOString().slice(0, 10),
    );
    const options = periodOptions(mondays, now);
    expect(options.monthly).toHaveLength(12);
    expect(options.monthly.at(-1)?.value).toBe('monthly:2026-01-01');
    expect(options.weekly).toHaveLength(8);
  });

  it('reads back only the first day of a month or a week', () => {
    expect(readPeriod('monthly:2026-11-01')).toEqual({
      kind: 'monthly',
      from: '2026-11-01',
      to: '2026-12-01',
    });
    expect(readPeriod('weekly:2026-12-21')).toEqual({ kind: 'weekly', from: '2026-12-21', to: '2026-12-28' });
    for (const value of [
      '',
      'monthly:2026-11-02',
      'weekly:2026-12-22',
      'daily:2026-12-22',
      'monthly:2026-13-01',
      'monthly:2026-11-01 ',
      '2026-11-01',
    ])
      expect(readPeriod(value), value).toBeNull();
  });
});

describe('a reader’s time zone', () => {
  const winter = new Date('2026-12-24T10:00:00Z');

  it('is chosen by region and place, under the names of today', () => {
    const regions = timeZones();
    expect(regions.map(({ region }) => region)).toEqual([
      'Africa',
      'America',
      'Antarctica',
      'Arctic',
      'Asia',
      'Atlantic',
      'Australia',
      'Europe',
      'Indian',
      'Pacific',
    ]);
    const zones = regions.flatMap((region) => region.zones);
    const placeOf = (zone: string) => zones.find((each) => each.zone === zone)?.place;
    expect(placeOf('Asia/Kolkata')).toBe('Kolkata');
    expect(placeOf('America/New_York')).toBe('New York');
    expect(placeOf('America/Argentina/Buenos_Aires')).toBe('Argentina, Buenos Aires');
    expect(placeOf('Europe/Kyiv')).toBe('Kyiv');
    for (const old of ['Asia/Calcutta', 'Europe/Kiev', 'America/Buenos_Aires', 'Pacific/Truk', 'UTC'])
      expect(placeOf(old), old).toBeUndefined();
    expect(new Set(zones.map((each) => each.zone)).size).toBe(zones.length);
    // In the order somebody looks a place up in.
    const asia = regions.find(({ region }) => region === 'Asia')!.zones.map(({ place }) => place);
    expect(asia).toEqual([...asia].sort((a, b) => a.localeCompare(b, 'en')));
  });

  it('goes by its letters where English has some, and by its place where it has none', () => {
    expect(zoneWords('Asia/Kolkata', winter)).toBe('IST');
    expect(zoneWords('Europe/London', winter)).toBe('GMT');
    expect(zoneWords('Europe/London', new Date('2026-07-01T10:00:00Z'))).toBe('BST');
    expect(zoneWords('America/New_York', winter)).toBe('EST');
    expect(zoneWords('Asia/Singapore', winter)).toBe('Singapore');
    expect(zoneWords('UTC', winter)).toBe('UTC');
  });
});
