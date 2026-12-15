import { describe, expect, it } from 'vitest';
import {
  FAILURE_RATE_MIN_FINISHED,
  balanceLow,
  failureRate,
  failureRateAlarming,
  formatMicros,
  queueDelayed,
  spendOverBudget,
  splitCostEvenly,
} from '../src';

describe('splitCostEvenly (section 4.8)', () => {
  it('gives every link the same share and the first one the remainder, adding up exactly', () => {
    // One standard task, $0.0012, shared by three projects: 400 micros each.
    expect(splitCostEvenly(1200, 3)).toEqual([400, 400, 400]);
    // A priority task, $0.0024, shared by seven: 342 each, and 6 more for the first.
    expect(splitCostEvenly(2400, 7)).toEqual([348, 342, 342, 342, 342, 342, 342]);
    expect(splitCostEvenly(2400, 7).reduce((a, b) => a + b, 0)).toBe(2400);
    expect(splitCostEvenly(1200, 1)).toEqual([1200]);
    expect(splitCostEvenly(0, 2)).toEqual([0, 0]);
  });

  it('refuses fractions of a micro and an empty split', () => {
    expect(() => splitCostEvenly(1.5, 2)).toThrow(RangeError);
    expect(() => splitCostEvenly(1200, 0)).toThrow(RangeError);
  });
});

describe('alert rules (section 4.8)', () => {
  it('reads "not enough runs" as no rate at all, never as 0%', () => {
    expect(failureRate({ finished: 0, failed: 0 })).toBeNull();
    expect(failureRate({ finished: 40, failed: 10 })).toBe(0.25);
  });

  it('alerts on a failure rate of 20% or more over at least 20 finished tasks', () => {
    expect(failureRateAlarming({ finished: 40, failed: 8 })).toBe(true);
    expect(failureRateAlarming({ finished: 40, failed: 7 })).toBe(false);
    expect(failureRateAlarming({ finished: FAILURE_RATE_MIN_FINISHED - 1, failed: 19 })).toBe(false);
  });

  it('compares spend with the budget and the balance with its threshold', () => {
    expect(spendOverBudget(5_000_000, 5_000_000)).toBe(true);
    expect(spendOverBudget(4_999_999, 5_000_000)).toBe(false);
    expect(spendOverBudget(9_000_000, null)).toBe(false);
    expect(balanceLow(9_999_999, 10_000_000)).toBe(true);
    expect(balanceLow(null, 10_000_000)).toBe(false);
  });

  it('counts a queue as delayed after 15 minutes', () => {
    expect(queueDelayed(15 * 60)).toBe(true);
    expect(queueDelayed(15 * 60 - 1)).toBe(false);
    expect(queueDelayed(null)).toBe(false);
  });

  it('formats micros as exact dollars', () => {
    expect(formatMicros(1200)).toBe('$0.0012');
    expect(formatMicros(108_000)).toBe('$0.108');
    expect(formatMicros(2_500_000)).toBe('$2.50');
    expect(formatMicros(0)).toBe('$0.00');
  });
});
