import { EXTRACTION_BUDGET_MICROS } from '../extraction';
import { DAILY_RUNS_PER_CHECK, ENGINES, RUNS_PER_CHECK } from '../scope';
import type { MetricAnswer } from './input';

/*
 * Volume (F2-18), the range rule for daily prompts (gap G5; decision S06-06) and the week before.
 */

/** The Monday before a `YYYY-MM-DD` Monday. */
export function previousWeek(week: string): string {
  const date = new Date(`${week}T00:00:00Z`);
  return new Date(date.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
}

/** Weeks and days in a month for planning volumes, as the requirements count them. */
export const WEEKS_PER_MONTH = 4.33;
export const DAYS_PER_MONTH = 30;

/** Answers a month = W·R·E·4.33 + D·R·E·30. */
export function monthlyAnswers(input: {
  readonly weeklyPrompts: number;
  readonly dailyPrompts: number;
  /** Runs per daily check: once a day (FD-05) unless given, as the requirements' example runs them 3 times. */
  readonly dailyRuns?: number;
  readonly weeklyRuns?: number;
  readonly engines?: number;
}): { readonly weekly: number; readonly daily: number; readonly total: number } {
  const engines = input.engines ?? ENGINES.length;
  const weekly = input.weeklyPrompts * (input.weeklyRuns ?? RUNS_PER_CHECK) * engines * WEEKS_PER_MONTH;
  const daily = input.dailyPrompts * (input.dailyRuns ?? DAILY_RUNS_PER_CHECK) * engines * DAYS_PER_MONTH;
  return { weekly, daily, total: weekly + daily };
}

/**
 * What a tracked answer is planned to cost (step 08's cost check): DataForSEO's standard-queue
 * task ($0.0012, as the adapters charge it) and the extraction budget ($0.0005, SP-24).
 */
export const PLANNED_TASK_MICROS = 1200;
export const PLANNED_ANSWER_MICROS = PLANNED_TASK_MICROS + EXTRACTION_BUDGET_MICROS;

/** A month's tracked answers and their planned cost, in millionths of a US dollar (F2-18). */
export function monthlyCost(input: Parameters<typeof monthlyAnswers>[0]): {
  readonly answers: number;
  readonly micros: number;
} {
  const answers = Math.round(monthlyAnswers(input).total);
  return { answers, micros: answers * PLANNED_ANSWER_MICROS };
}

/** A daily value is shown over this many daily runs, so it has a range like a weekly one. */
export const DAILY_RANGE_RUNS = 3;

/** The daily checks a daily value reads: as many days as it takes to make its runs (3 at one run a day). */
export const DAILY_WINDOW_CHECKS = Math.ceil(DAILY_RANGE_RUNS / DAILY_RUNS_PER_CHECK);

/**
 * The range rule for daily prompts (G5): with one run a day (FD-05) a single day has no range, so
 * a daily value is computed over the last 3 daily runs, each day taking the place of a run. The
 * metric functions then give the value, the lowest and highest day, and "not enough runs" when
 * fewer than 2 of the 3 days are valid. Days are given oldest first; each day's answers keep
 * their own run index only when a day has several runs.
 */
export function dailyWindow(days: readonly (readonly MetricAnswer[])[]): MetricAnswer[] {
  const window = days.slice(-DAILY_WINDOW_CHECKS);
  // Runs 1, 2 and 3 at one run a day, so a daily prompt sits beside weekly ones in a week's roll-up.
  const perDay = Math.max(DAILY_RUNS_PER_CHECK, ...window.flat().map((answer) => answer.run));
  return window.flatMap((answers, index) =>
    answers.map((answer) => ({ ...answer, run: index * perDay + answer.run })),
  );
}
