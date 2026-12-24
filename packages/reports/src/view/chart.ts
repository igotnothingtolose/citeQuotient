import { dayStart } from '@cq/core';
import type { ReportEvent, ReportTrend, TrendWeek } from '../report';

/*
 * Where everything on the trend chart stands (F6-03; DR-01, "charts as SVG"). Worked out apart from the
 * drawing: a week stands at the day it was asked on, a week without a number breaks the line, and
 * letters that would touch stand under each other.
 */

export const CHART = { width: 650, left: 40, right: 646, first: 54, last: 627 } as const;
const PLOT_HEIGHT = 158;
/** Room for two rows of letters over the plot; more rows push it down. */
const TOP = 32;
const ROW = 18;
const LETTER = 9;
/** Room for a day's label on the axis. */
const LABEL_WIDTH = 42;

export interface ChartPoint {
  readonly week: TrendWeek;
  readonly x: number;
  readonly y: number;
  readonly high: number;
  readonly low: number;
}

export interface TrendChart {
  readonly height: number;
  readonly top: number;
  readonly bottom: number;
  readonly grid: readonly { readonly y: number; readonly label: string }[];
  /** Weeks in a row that have a number, so that each stretch is one line. */
  readonly stretches: readonly (readonly ChartPoint[])[];
  readonly days: readonly { readonly x: number; readonly on: string }[];
  readonly shade: { readonly x: number; readonly width: number };
  readonly letters: readonly { readonly x: number; readonly y: number; readonly event: ReportEvent }[];
  /** The latest value, written over its point. */
  readonly latest: { readonly x: number; readonly y: number; readonly text: string } | null;
}

/** Steps a reader can count in, in percent. */
const STEPS = [0.5, 1, 2, 5, 10, 20, 25] as const;

/** Gridlines around the values: at most six, in whole steps, never under 0% or over 100%. */
export function percentScale(low: number, high: number): { readonly lines: number[]; readonly step: number } {
  const [from, to] = [low * 100, high * 100];
  const step = STEPS.find((each) => Math.ceil(to / each - 1e-9) - Math.floor(from / each + 1e-9) <= 5) ?? 25;
  let first = Math.floor(from / step + 1e-9);
  let last = Math.ceil(to / step - 1e-9);
  // A flat line still needs two lines to lie between.
  while (last - first < 2) {
    if (last * step < 100) last += 1;
    if (last - first < 2 && first > 0) first -= 1;
  }
  return { lines: Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step), step };
}

export function trendChart(trend: ReportTrend, events: readonly ReportEvent[]): TrendChart | null {
  const { weeks } = trend;
  const known = weeks.filter((week) => week.value !== null);
  const [firstWeek, lastWeek] = [weeks[0], weeks.at(-1)];
  if (!firstWeek || !lastWeek || known.length === 0) return null;

  const time = (day: string): number => dayStart(day).getTime();
  const [start, span] = [time(firstWeek.on), time(lastWeek.on) - time(firstWeek.on)];
  const x = (day: string): number =>
    span === 0 ? CHART.last : CHART.first + ((time(day) - start) / span) * (CHART.last - CHART.first);
  const inside = (at: number): number => Math.min(CHART.right, Math.max(CHART.left, at));

  // Each letter takes the first row where it touches no other.
  const rows: number[] = [];
  const placed = events.map((event) => {
    const at = Math.min(CHART.width - LETTER - 1, Math.max(LETTER + 1, x(event.on)));
    let row = rows.findIndex((end) => at - end >= 2 * LETTER + 2);
    if (row === -1) row = rows.length;
    rows[row] = at;
    return { event, x: at, row };
  });
  const top = TOP + Math.max(0, rows.length - 2) * ROW;
  const bottom = top + PLOT_HEIGHT;

  const { lines } = percentScale(
    Math.min(...known.map((week) => week.low ?? week.value ?? 0)),
    Math.max(...known.map((week) => week.high ?? week.value ?? 0)),
  );
  const [floor, ceiling] = [lines[0] ?? 0, lines.at(-1) ?? 100];
  const y = (value: number): number => bottom - ((value * 100 - floor) / (ceiling - floor)) * PLOT_HEIGHT;

  const stretches: ChartPoint[][] = [[]];
  for (const week of weeks) {
    if (week.value === null) {
      stretches.push([]);
      continue;
    }
    stretches.at(-1)?.push({
      week,
      x: x(week.on),
      y: y(week.value),
      high: y(week.high ?? week.value),
      low: y(week.low ?? week.value),
    });
  }

  // From the latest day back, each day's label where the next one leaves it room.
  const days: { x: number; on: string }[] = [];
  for (const week of [...weeks].reverse()) {
    const at = x(week.on);
    if (days.every((day) => day.x - at >= LABEL_WIDTH)) days.push({ x: at, on: week.on });
  }

  const from = inside(x(trend.from));
  const drawn = stretches.filter((stretch) => stretch.length > 0);
  const end = drawn.at(-1)?.at(-1);
  const beforeEnd = drawn.at(-1)?.at(-2);
  return {
    height: bottom + 42,
    top,
    bottom,
    grid: lines.map((line) => ({ y: y(line / 100), label: `${Number(line.toFixed(1))}%` })),
    stretches: drawn,
    days: days.reverse(),
    shade: { x: from, width: CHART.right - from },
    letters: placed.map(({ event, x: at, row }) => ({ event, x: at, y: LETTER + 3 + row * ROW })),
    latest: end
      ? {
          x: end.x,
          // Clear of the band, also where the band comes down towards the last point.
          y: Math.max(top + 12, (beforeEnd ? Math.min(end.high, slope(beforeEnd, end)) : end.high) - 7),
          text: end.week.text,
        }
      : null,
  };
}

/** How high the band's edge is where the label over the last point begins. */
const slope = (from: ChartPoint, to: ChartPoint): number =>
  to.high + ((from.high - to.high) * Math.min(20, to.x - from.x)) / (to.x - from.x);
