import { describe, expect, it } from 'vitest';
import { buildMonthlyReport, periodWords, TREND_WEEKS, type MonthlyInput, type MonthlyReport } from '../src';
import { CHART, percentScale, trendChart } from '../src/view/chart';
import { reportTrend } from '../src/trend';
import type { ReportEvent, ReportTrend, TrendWeek } from '../src';
import { monthOf, NOVEMBER, PIPELOOP, questions, thursdays, world } from './world';

// F6-03, F6-13 and F6-14: the weekly share of voice, and where each week stands on the chart.

const ASKED = questions(20);
const FEW = questions(5);
const half = () => ({ place: 1, rivals: [PIPELOOP] });
const drawn = (input: MonthlyInput) => reportTrend(input, periodWords(input.period, input.soFar));
const made = (input: MonthlyInput): MonthlyReport => {
  const built = buildMonthlyReport(input);
  if ('failure' in built) throw new Error(built.failure);
  return built.report;
};

describe('the weeks drawn', () => {
  it('go back 12 weeks at most, each on the day it was asked', () => {
    const { trend, days } = drawn(monthOf(world(ASKED, thursdays('2026-07-02', '2026-11-26'), half)));
    expect(trend.weeks).toHaveLength(TREND_WEEKS);
    expect(trend.weeks.map((week) => week.on)).toEqual(thursdays('2026-09-10', '2026-11-26'));
    expect(days.get('2026-11-23')).toBe('2026-11-26');
  });

  it('begin with the first week that has a number, not with empty ones before it', () => {
    const { trend } = drawn(monthOf(world(ASKED, thursdays('2026-11-05', '2026-11-26'), half)));
    expect(trend.weeks[0]).toMatchObject({ on: '2026-11-05', text: '50.0%' });
  });

  it('put a missed week on its usual weekday, without a value', () => {
    const days = thursdays('2026-10-01', '2026-11-26').filter((day) => day !== '2026-10-22');
    const { trend, gaps } = drawn(monthOf(world(ASKED, days, half)));
    expect(trend.weeks.find((week) => week.on === '2026-10-22')).toMatchObject({
      value: null,
      text: 'Not checked',
    });
    expect(gaps).toEqual([{ week: '2026-10-19', reason: 'Not checked' }]);
  });

  it('leave out the last days of a month whose week goes on, when a daily question had only begun it', () => {
    // 30 November is a Monday: that week's three daily checks are December's.
    const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
    const daily = world([{ id: 'd1', text: 'Asked daily', daily: true }], days, half);
    const report = made(monthOf(daily));
    expect(report.trend.weeks.at(-1)?.on).toBe('2026-11-29');
    // Its answers still count in the month.
    expect(report.method[0]).toContain('on 30 days from 1 November 2026 to 30 November 2026');
  });

  it('say what the band is: runs for a few questions, an interval for many (DR-02)', () => {
    const month = thursdays('2026-11-05', '2026-11-26');
    expect(drawn(monthOf(world(FEW, month, half)))).toMatchObject({
      resampled: false,
      trend: { band: 'Line: the week’s value over 3 runs. Band: lowest to highest run.' },
    });
    expect(drawn(monthOf(world(ASKED, month, half)))).toMatchObject({
      resampled: true,
      trend: { band: 'Line: the week’s value over 3 runs. Band: the 95% interval over the questions.' },
    });
    const grown = world(ASKED, month, ({ index, day }) =>
      day < '2026-11-12' && index > 4 ? { missing: true } : half(),
    );
    expect(drawn(monthOf(grown)).trend.band).toMatch(
      /^Line: the week’s value over 3 runs\. Band: (the 95% interval over the questions|lowest to highest run)/,
    );
  });

  it('tell the method about resampling only when the band was resampled', () => {
    const month = thursdays('2026-11-05', '2026-11-26');
    expect(made(monthOf(world(FEW, month, half))).method[1]).not.toContain('bootstrap');
    expect(made(monthOf(world(ASKED, month, half))).method[1]).toContain('95% bootstrap interval');
  });

  it('are told in a sentence to whoever cannot see the line', () => {
    const rising = world(ASKED, thursdays('2026-11-05', '2026-11-26'), ({ day }) =>
      day === '2026-11-19' ? { place: 1 } : half(),
    );
    expect(drawn(monthOf(rising)).trend.label).toBe(
      'Weekly share of voice for Corvana from 5 Nov 2026 to 26 Nov 2026: 50.0% at the start, 50.0% at the end and 100.0% at its highest, on 19 Nov.',
    );
    expect(drawn(monthOf(world(ASKED, ['2026-11-26'], half))).trend.label).toBe(
      'Weekly share of voice for Corvana: 50.0% on 26 Nov 2026, its only week so far.',
    );
  });
});

const week = (on: string, value: number | null, spread = 0.01): TrendWeek => ({
  on,
  value,
  low: value === null ? null : value - spread,
  high: value === null ? null : value + spread,
  text: value === null ? 'Not checked' : `${(value * 100).toFixed(1)}%`,
  range: null,
});
const trendOf = (weeks: readonly TrendWeek[]): ReportTrend => ({
  weeks,
  from: NOVEMBER.from,
  to: weeks.at(-1)?.on ?? NOVEMBER.from,
  period: 'November',
  band: '',
  label: '',
});
const event = (letter: string, on: string): ReportEvent => ({ letter, on, day: '', text: '' });

describe('the chart', () => {
  it('puts gridlines at steps a reader can count in, inside 0% to 100%', () => {
    expect(percentScale(0.085, 0.162)).toEqual({ lines: [8, 10, 12, 14, 16, 18], step: 2 });
    expect(percentScale(0, 0.004).lines).toEqual([0, 0.5, 1]);
    expect(percentScale(0.31, 0.92).lines).toEqual([20, 40, 60, 80, 100]);
    expect(percentScale(0, 1).lines).toEqual([0, 20, 40, 60, 80, 100]);
    // A flat line lies between two lines, also at either end.
    expect(percentScale(0, 0).lines).toEqual([0, 0.5, 1]);
    expect(percentScale(1, 1).lines).toEqual([99, 99.5, 100]);
    for (const [low, high] of [
      [0.5, 0.5],
      [0.123, 0.127],
      [0.001, 0.999],
      [0.4, 0.61],
    ] as const) {
      const { lines } = percentScale(low, high);
      expect(lines.length).toBeGreaterThanOrEqual(3);
      expect(lines.length).toBeLessThanOrEqual(6);
      expect(lines[0]).toBeLessThanOrEqual(low * 100);
      expect(lines.at(-1)).toBeGreaterThanOrEqual(high * 100);
    }
  });

  it('breaks the line at a week without a number (F6-14)', () => {
    const chart = trendChart(
      trendOf([
        week('2026-11-05', 0.1),
        week('2026-11-12', 0.12),
        week('2026-11-19', null),
        week('2026-11-26', 0.11),
      ]),
      [],
    )!;
    expect(chart.stretches.map((stretch) => stretch.map((point) => point.week.on))).toEqual([
      ['2026-11-05', '2026-11-12'],
      ['2026-11-26'],
    ]);
    // The missed week keeps its place on the axis.
    expect(chart.days.map((day) => day.on)).toEqual(['2026-11-05', '2026-11-12', '2026-11-19', '2026-11-26']);
  });

  it('stands every week inside the frame, in the order of its days', () => {
    const chart = trendChart(
      trendOf(thursdays('2026-09-10', '2026-11-26').map((on, i) => week(on, 0.05 + i / 100))),
      [event('A', '2026-09-10'), event('B', '2026-11-29')],
    )!;
    const points = chart.stretches.flat();
    expect(points).toHaveLength(12);
    expect(points.map((point) => point.x)).toEqual([...points.map((point) => point.x)].sort((a, b) => a - b));
    for (const { x, y, high, low } of points) {
      expect(x).toBeGreaterThanOrEqual(CHART.left);
      expect(x).toBeLessThanOrEqual(CHART.right);
      expect(high).toBeLessThanOrEqual(y);
      expect(y).toBeLessThanOrEqual(low);
      expect(low).toBeLessThanOrEqual(chart.bottom);
      expect(high).toBeGreaterThanOrEqual(chart.top);
    }
    for (const { x } of chart.letters) {
      expect(x).toBeGreaterThan(9);
      expect(x).toBeLessThan(CHART.width - 9);
    }
    // No two day labels touch, and the latest day always has one.
    const xs = chart.days.map((day) => day.x);
    expect(chart.days.at(-1)?.on).toBe('2026-11-26');
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(42);
    expect(chart.latest?.text).toBe('16.0%');
  });

  it('stacks letters that would touch, and makes room for many', () => {
    const weeks = [week('2026-11-05', 0.1), week('2026-11-26', 0.12)];
    const same = (count: number) =>
      trendChart(
        trendOf(weeks),
        Array.from({ length: count }, (_, i) => event(String.fromCharCode(65 + i), '2026-11-19')),
      )!;
    const ys = same(4).letters.map((letter) => letter.y);
    expect(new Set(ys).size).toBe(4);
    expect(Math.max(...ys) + 9).toBeLessThanOrEqual(same(4).top + 18);
    expect(same(1).top).toBe(32);
    expect(same(5).top).toBeGreaterThan(same(2).top);
  });

  it('draws a single week, and nothing without one', () => {
    const chart = trendChart(trendOf([week('2026-11-26', 0.13)]), [])!;
    expect(chart.stretches[0]?.[0]?.x).toBe(CHART.last);
    expect(trendChart(trendOf([]), [])).toBeNull();
    expect(trendChart(trendOf([week('2026-11-26', null)]), [])).toBeNull();
  });
});
