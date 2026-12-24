import {
  addDays,
  dayStart,
  fixEvidence,
  materialiseWeek,
  metricAnswerOf,
  periodHolding,
  presenceOf,
  previousPeriod,
  type MetricRow,
  type PromptInfo,
  type PromptPresence,
  type ReportPeriod,
} from '@cq/core';
import type { ClientReport, MonthlyInput, ReportCheck, ReportFix, WeeklyInput } from '@cq/reports';
import { SAMPLE_WEEKLY } from '@cq/reports/sample';
import { pageKey } from '@cq/worker/sources';
import { CORVANA_OTHERS, SPEC_NOISE, specExtractor, specProject, type SpecCheck } from '../src/spec';
import {
  askedOn,
  REPORT_FIXES,
  REPORT_MADE_AT,
  REPORT_PROJECT,
  REPORT_WEEKS,
  reportChecks,
} from '../src/spec-report';
import { brandRefs, checkInputs, historyOf, runsOf } from '../src/spec-weeks';

/*
 * Step 13's fixture without a database: its weeks put through the metric layer as the metrics job does,
 * and what the worker would read of them for its two reports. A question's id is its text here.
 */

const project = REPORT_PROJECT;
const brands = brandRefs(project, 0);
const client = brands[0]!;
const rivals = brands
  .filter((brand) => brand.role === 'rival')
  .map(({ id, name }) => ({ id, name }))
  .sort((a, b) => a.name.localeCompare(b.name));

export const CHECKS: readonly SpecCheck[] = reportChecks(
  brands,
  specExtractor(specProject({ setAside: CORVANA_OTHERS }, project, brands)),
);
const isBranded = (question: string): boolean =>
  CHECKS.find((check) => check.prompt === question)?.branded ?? false;

/** Weeks of history that a week's verdicts read. */
const HISTORY_WEEKS = 4;

function weeklyRows(): MetricRow[] {
  const prompts = new Map(
    project.prompts.map(({ text, intent, language }): [string, PromptInfo] => [
      text,
      { id: text, intent, language, branded: isBranded(text) },
    ]),
  );
  const rows: MetricRow[] = [];
  let lastWeek = new Map<string, PromptPresence>();
  for (const week of REPORT_WEEKS) {
    const checks = checkInputs(CHECKS, week, askedOn(week));
    const history = historyOf(rows.filter((row) => row.week >= addDays(week, -7 * HISTORY_WEEKS)));
    rows.push(
      ...materialiseWeek({
        week,
        clientBrandId: client.id,
        rivalBrandIds: rivals.map((rival) => rival.id),
        prompts,
        checks,
        history,
        lastWeek,
        noise: SPEC_NOISE,
      }),
    );
    lastWeek = presenceOf({ prompts, checks });
  }
  return rows;
}

const reportCheck = (check: SpecCheck): ReportCheck => ({
  id: `${check.week}|${check.prompt}`,
  prompt_id: check.prompt,
  checked_on: askedOn(check.week),
  daily: false,
  branded: check.branded,
  answers: runsOf(check).map((run, index) => ({
    ...run,
    link_id: run.status === 'ok' ? `${check.week}|${check.prompt}|${run.engine}|${run.run}` : null,
    claims: check.answers[index]!.extraction?.claims ?? [],
  })),
});
const checksIn = ({ from, to }: ReportPeriod): ReportCheck[] =>
  CHECKS.filter((check) => askedOn(check.week) >= from && askedOn(check.week) < to).map(reportCheck);

/** The fixes with the before and after that the minute's job stores. */
function fixes(): ReportFix[] {
  const answers = CHECKS.flatMap((check) =>
    runsOf(check).map((run) => ({
      at: dayStart(askedOn(check.week)),
      branded: check.branded,
      version: check.prompt,
      answer: metricAnswerOf(run),
    })),
  );
  return REPORT_FIXES.map((fix): ReportFix => {
    const targets = fix.questions
      .filter((question) => !isBranded(question))
      .map((question) => ({ prompt_id: question, engines: null }));
    return {
      title: fix.title,
      status: fix.status,
      owner: fix.ownerRole,
      due_on: fix.dueOn,
      done_at: fix.doneAt,
      won_at: fix.won?.at ?? null,
      questions: targets.length,
      evidence:
        fix.doneAt === null
          ? null
          : fixEvidence({ done: new Date(fix.doneAt), targets, clientKey: client.id, answers }),
    };
  });
}

/** What the worker reads for the two reports of the end of November. */
export function reportInputs(): { readonly monthly: MonthlyInput; readonly weekly: WeeklyInput } {
  const month = periodHolding('monthly', '2026-11-26');
  const both = {
    soFar: false,
    project: { name: project.brandName, market: project.market, device: 'desktop' },
    client: { id: client.id, short: 'Corvana' },
    questions: project.prompts.map(({ text, language }) => ({ id: text, text, language })),
    rows: weeklyRows(),
    checkedOn: new Map(REPORT_WEEKS.map((week) => [week, askedOn(week)])),
    fixes: fixes(),
  } as const;
  return {
    monthly: {
      ...both,
      period: month,
      madeAt: REPORT_MADE_AT,
      rivals,
      checks: checksIn(month),
      before: checksIn(previousPeriod(month)),
      facts: true,
      pageKey,
    },
    weekly: {
      ...both,
      period: periodHolding('weekly', '2026-11-26'),
      madeAt: new Date(SAMPLE_WEEKLY.madeAt),
      liveView: SAMPLE_WEEKLY.liveView,
    },
  };
}

/**
 * A report to be compared with the sample, without what changes with the ids a database gives: which
 * answers it opens, the order of its questions, and the chart's band. Values have three decimals.
 */
export function comparable(report: ClientReport): unknown {
  const answers = new Set(report.evidence);
  const weeks = report.trend.weeks.map((week) => ({ ...week, low: null, high: null }));
  return JSON.parse(
    JSON.stringify({ ...report, trend: { ...report.trend, weeks } }, (_, value: unknown) => {
      if (typeof value === 'number') return Math.round(value * 1000) / 1000;
      if (typeof value === 'string') return answers.has(value) ? 'an answer' : value;
      return isQuestions(value) ? value.toSorted((a, b) => a.text.localeCompare(b.text)) : value;
    }),
  );
}

/** Whether a part of a report is a list of questions: those that name the client, those won or lost. */
const isQuestions = (value: unknown): value is { readonly text: string }[] =>
  Array.isArray(value) &&
  value.every((item: unknown) => typeof item === 'object' && item !== null && 'language' in item);

/**
 * How far the edges of a report's band lie from another's, at most. They come from drawing the questions
 * at random in the order of their ids, so with other ids they are not quite the same.
 */
export function bandsApart(report: ClientReport, other: ClientReport): number {
  const edges = ({ trend }: ClientReport) => trend.weeks.flatMap(({ low, high }) => [low!, high!]);
  const others = edges(other);
  return Math.max(...edges(report).map((edge, index) => Math.abs(edge - others[index]!)));
}
