import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  dayOf,
  daysBetween,
  documentNumber,
  financialYear,
  lastDayOf,
  longDay,
  monthName,
  periodFrom,
  periodWords,
  startOfDay,
} from '../src/index';

describe('billing days start at midnight in India', () => {
  it('puts a moment on its day there', () => {
    expect(dayOf(new Date('2026-12-20T18:29:59Z'))).toBe('2026-12-20');
    expect(dayOf(new Date('2026-12-20T18:30:00Z'))).toBe('2026-12-21');
    expect(startOfDay('2026-12-21').toISOString()).toBe('2026-12-20T18:30:00.000Z');
    expect(dayOf(startOfDay('2027-02-28'))).toBe('2027-02-28');
  });

  it('counts days over months and leap years', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(daysBetween('2026-11-21', '2026-12-21')).toBe(30);
  });

  it('renews on the same day of the month, and comes back to the 31st after a short month', () => {
    expect(addMonths('2026-11-21', 1)).toBe('2026-12-21');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-02-28', 1, 31)).toBe('2027-03-31');
    expect(addMonths('2028-02-29', 12)).toBe('2029-02-28');
    expect(addMonths('2026-12-31', 2)).toBe('2027-02-28');
  });

  it('gives periods from one midnight to another, a last day, and words for both', () => {
    const month = periodFrom('2026-11-21', 'month');
    expect(month.start.toISOString()).toBe('2026-11-20T18:30:00.000Z');
    expect(month.end.toISOString()).toBe('2026-12-20T18:30:00.000Z');
    expect(lastDayOf(month)).toBe('2026-12-20');
    expect(periodWords(month)).toBe('21 Nov – 20 Dec 2026');
    expect(periodWords(periodFrom('2026-12-21', 'month'))).toBe('21 Dec 2026 – 20 Jan 2027');
    expect(periodWords(periodFrom('2026-12-21', 'year'))).toBe('21 Dec 2026 – 20 Dec 2027');
    expect(longDay('2027-01-05')).toBe('5 Jan 2027');
    expect(monthName('2026-12')).toBe('December 2026');
  });
});

describe('document numbers (F8-09)', () => {
  it('follow the financial year, April to March', () => {
    expect(financialYear('2026-12-21')).toBe('2026-27');
    expect(financialYear('2027-03-31')).toBe('2026-27');
    expect(financialYear('2027-04-01')).toBe('2027-28');
    expect(financialYear('2099-12-31')).toBe('2099-00');
  });

  it('are the prototype’s, and never longer than the 16 characters GST allows', () => {
    expect(documentNumber('invoice', '2026-12-21', 142)).toBe('INV/2026-27/0142');
    expect(documentNumber('credit_note', '2027-04-01', 1)).toBe('CN/2027-28/0001');
    expect(documentNumber('invoice', '2026-12-21', 9_999)).toHaveLength(16);
    expect(() => documentNumber('invoice', '2026-12-21', 10_000)).toThrow(/16 characters/);
    expect(() => documentNumber('invoice', '2026-12-21', 0)).toThrow(/starts at 1/);
  });
});
