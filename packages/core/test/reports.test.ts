import { describe, expect, it } from 'vitest';
import {
  REPORT_COMMENT_PLACES,
  REPORT_KINDS,
  REPORT_SEND_DAYS,
  SEND_DAYS_OF,
  TILE_METRICS,
  addDays,
  agencyPath,
  dueAt,
  isSendDay,
  isTimeZone,
  lastDay,
  liveViewPath,
  oneClickUnsubscribePath,
  nextSendDay,
  periodHolding,
  periodSentOn,
  prepareAt,
  previousPeriod,
  reportLinkPath,
  unsubscribePath,
  weeksOf,
} from '../src';

// Step 13 section 4.3 and 4.9: what a report covers, the day it goes out and 9:00 on whose clock
// (F6-02, F6-06, F6-14).

const month = (from: string, to: string) => ({ kind: 'monthly', from, to });
const week = (from: string, to: string) => ({ kind: 'weekly', from, to });

describe('what a report covers', () => {
  it('is a calendar month, whatever its length', () => {
    expect(periodHolding('monthly', '2026-11-30')).toEqual(month('2026-11-01', '2026-12-01'));
    expect(periodHolding('monthly', '2027-02-01')).toEqual(month('2027-02-01', '2027-03-01'));
    expect(periodHolding('monthly', '2028-02-29')).toEqual(month('2028-02-01', '2028-03-01'));
    expect(periodHolding('monthly', '2026-12-31')).toEqual(month('2026-12-01', '2027-01-01'));
    expect(lastDay(periodHolding('monthly', '2026-11-05'))).toBe('2026-11-30');
  });

  it('is a week from Monday to Sunday', () => {
    const expected = week('2026-11-30', '2026-12-07');
    for (const day of ['2026-11-30', '2026-12-03', '2026-12-06'])
      expect(periodHolding('weekly', day)).toEqual(expected);
    expect(periodHolding('weekly', '2026-12-07').from).toBe('2026-12-07');
  });

  it('is compared with the one before, across a year too', () => {
    expect(previousPeriod(periodHolding('monthly', '2027-01-15'))).toEqual(month('2026-12-01', '2027-01-01'));
    expect(previousPeriod(periodHolding('weekly', '2027-01-04'))).toEqual(week('2026-12-28', '2027-01-04'));
  });

  it('takes the agency’s comment beside the whole or one of the four metrics, and nowhere else (F6-14)', () => {
    expect([...REPORT_COMMENT_PLACES].sort()).toEqual(['report', ...TILE_METRICS].sort());
  });

  it('names the weeks a month touches', () => {
    expect(weeksOf(periodHolding('monthly', '2026-11-10'))).toEqual([
      '2026-10-26',
      '2026-11-02',
      '2026-11-09',
      '2026-11-16',
      '2026-11-23',
      '2026-11-30',
    ]);
    expect(weeksOf(periodHolding('weekly', '2026-12-02'))).toEqual(['2026-11-30']);
  });
});

describe('the days a report goes out (F6-06)', () => {
  it('offers each kind its own days', () => {
    expect(REPORT_KINDS.flatMap((kind) => SEND_DAYS_OF[kind])).toEqual([...REPORT_SEND_DAYS]);
  });

  it('is the 1st, or the 2nd day from Monday to Friday', () => {
    expect(nextSendDay('first_of_month', '2026-12-01')).toBe('2026-12-01');
    expect(nextSendDay('first_of_month', '2026-12-02')).toBe('2027-01-01');
    // 1 December 2026 is a Tuesday; 1 August 2026 a Saturday; 1 November 2026 a Sunday; 1 May 2026 a Friday.
    expect(nextSendDay('second_working_day', '2026-12-01')).toBe('2026-12-02');
    expect(nextSendDay('second_working_day', '2026-08-01')).toBe('2026-08-04');
    expect(nextSendDay('second_working_day', '2026-11-01')).toBe('2026-11-03');
    expect(nextSendDay('second_working_day', '2026-05-01')).toBe('2026-05-04');
    // The weekend after the 1st working day is not a second one.
    expect(isSendDay('second_working_day', '2026-05-02')).toBe(false);
  });

  it('is each Monday or each Friday', () => {
    expect(nextSendDay('monday', '2026-12-01')).toBe('2026-12-07');
    expect(nextSendDay('monday', '2026-12-07')).toBe('2026-12-07');
    expect(nextSendDay('friday', '2026-12-05')).toBe('2026-12-11');
  });

  it('covers the month or week that has just ended', () => {
    expect(periodSentOn('first_of_month', '2026-12-01')).toEqual(month('2026-11-01', '2026-12-01'));
    expect(periodSentOn('second_working_day', '2026-12-02')).toEqual(month('2026-11-01', '2026-12-01'));
    expect(periodSentOn('monday', '2026-12-07')).toEqual(week('2026-11-30', '2026-12-07'));
  });

  it('on a Friday covers that week once its checks are in, and never the same week twice', () => {
    const friday = '2026-12-04';
    const [last, own] = [week('2026-11-23', '2026-11-30'), week('2026-11-30', '2026-12-07')];
    expect(periodSentOn('friday', friday, { thisWeekIn: true, lastWeekReported: false })).toEqual(own);
    expect(periodSentOn('friday', friday, { thisWeekIn: false, lastWeekReported: false })).toEqual(last);
    expect(periodSentOn('friday', friday, { thisWeekIn: false, lastWeekReported: true })).toEqual(own);
  });
});

describe('9:00 on each recipient’s clock (F6-06, F6-14)', () => {
  const at = (day: string, zone: string) => dueAt(day, zone).toISOString();

  it('is a different moment in India, the UK and the US', () => {
    expect(at('2026-12-01', 'Asia/Kolkata')).toBe('2026-12-01T03:30:00.000Z');
    expect(at('2026-12-01', 'Europe/London')).toBe('2026-12-01T09:00:00.000Z');
    expect(at('2026-12-01', 'America/New_York')).toBe('2026-12-01T14:00:00.000Z');
    expect(at('2026-12-01', 'America/Los_Angeles')).toBe('2026-12-01T17:00:00.000Z');
  });

  it('stays 9:00 through summer time, and on the days the clocks change', () => {
    expect(at('2026-07-01', 'Europe/London')).toBe('2026-07-01T08:00:00.000Z');
    // The UK moves on 29 March and 25 October 2026, the US on 8 March and 1 November 2026.
    expect(at('2026-03-29', 'Europe/London')).toBe('2026-03-29T08:00:00.000Z');
    expect(at('2026-10-25', 'Europe/London')).toBe('2026-10-25T09:00:00.000Z');
    expect(at('2026-03-08', 'America/New_York')).toBe('2026-03-08T13:00:00.000Z');
    expect(at('2026-11-01', 'America/New_York')).toBe('2026-11-01T14:00:00.000Z');
  });

  it('is the day before in UTC far to the east', () => {
    expect(at('2026-12-01', 'Pacific/Auckland')).toBe('2026-11-30T20:00:00.000Z');
    expect(at('2026-12-01', 'Asia/Kathmandu')).toBe('2026-12-01T03:15:00.000Z');
  });

  it('makes a report two hours before the first recipient is due it', () => {
    const november = periodSentOn('first_of_month', '2026-12-01');
    const zones = ['America/New_York', 'Asia/Kolkata', 'Europe/London'];
    expect(prepareAt('2026-12-01', zones, november).toISOString()).toBe('2026-12-01T01:30:00.000Z');
  });

  it('never makes one before its period is over', () => {
    const november = periodSentOn('first_of_month', '2026-12-01');
    expect(prepareAt('2026-12-01', ['Pacific/Auckland'], november).toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
  });

  it('does not wait for Sunday on a Friday that covers its own week', () => {
    const own = periodSentOn('friday', '2026-12-04', { thisWeekIn: true, lastWeekReported: false });
    expect(prepareAt('2026-12-04', ['Asia/Kolkata'], own).toISOString()).toBe('2026-12-04T01:30:00.000Z');
  });

  it('knows a time zone from something else', () => {
    for (const zone of ['Asia/Kolkata', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5', 'UTC'])
      expect(isTimeZone(zone), zone).toBe(true);
    for (const zone of ['', 'India', '+05:30', 'Asia/Nowhere', "Asia/Kolkata'; --", ' UTC'])
      expect(isTimeZone(zone), zone).toBe(false);
  });
});

describe('the paths of a client’s links (F6-02)', () => {
  it('start with the agency’s name', () => {
    expect(agencyPath('Northlight Digital')).toBe('northlight-digital');
    expect(agencyPath('  Crème & Co. (India) ')).toBe('creme-co-india');
    expect(agencyPath('A'.repeat(39) + ' Agency')).toBe('a'.repeat(39));
  });

  it('fall back to a plain word when the name has no Latin letters', () => {
    expect(agencyPath('उत्तरी प्रकाश')).toBe('agency');
    expect(agencyPath('***')).toBe('agency');
  });

  it('lead to a report, the live view and unsubscribing', () => {
    expect(reportLinkPath('northlight-digital', 'abc_-1')).toBe('/r/northlight-digital/abc_-1');
    expect(liveViewPath('northlight-digital', 'abc')).toBe('/live/northlight-digital/abc');
    expect(unsubscribePath('abc')).toBe('/u/abc');
    expect(oneClickUnsubscribePath('abc')).toBe('/u/abc/one-click');
  });
});

it('counts days in UTC', () => {
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
});
