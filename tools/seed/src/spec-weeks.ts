import {
  materialiseWeek,
  metricAnswerOf,
  type CheckInput,
  type HistoryRow,
  type MetricRow,
  type PromptInfo,
  type StoredRun,
} from '@cq/core';
import { NORTHLIGHT, type ProjectSpec } from './data';
import {
  SPEC_NOISE,
  SPEC_WEEKS,
  specChecks,
  type SpecBrandRef,
  type SpecCheck,
  type SpecClient,
} from './spec';

/*
 * The acceptance fixtures' two weeks through the metric layer without a database: the rows
 * `pnpm seed:spec` has the metrics job store, for the tests that check section 5's numbers here and
 * on the web app's screens.
 */

export interface SpecWeeksData {
  readonly client: SpecClient;
  readonly project: ProjectSpec;
  /** The client first, then its rivals. */
  readonly brands: readonly SpecBrandRef[];
  readonly checks: readonly SpecCheck[];
  /** Both weeks' rows. A prompt's id is its text here. */
  readonly rows: readonly MetricRow[];
}

const idOf = (project: number, brand: number) =>
  `5bec0000-0000-4000-8000-${String(project).padStart(4, '0')}${String(brand).padStart(8, '0')}`;

/** A project's brands under made-up ids, the client first. */
export function brandRefs(project: ProjectSpec, index: number): SpecBrandRef[] {
  return [
    { id: idOf(index, 0), name: project.client.name, role: 'client', domains: project.domains },
    ...project.rivals.map((rival, at): SpecBrandRef => ({
      id: idOf(index, at + 1),
      name: rival.name,
      role: 'rival',
      domains: rival.domains ?? [],
    })),
  ];
}

/** A check's answers as the database gives them to the metric layer. */
export const runsOf = ({ prompt, answers }: SpecCheck): StoredRun[] =>
  answers.map((answer) => ({
    prompt_id: prompt,
    engine: answer.engine,
    run: answer.run,
    status: answer.status,
    model_label: answer.modelLabel,
    extraction: answer.extraction,
  }));

/** A week's checks as the metrics job reads them. */
export function checkInputs(checks: readonly SpecCheck[], week: string, checkedOn = week): CheckInput[] {
  return checks
    .filter((check) => check.week === week)
    .map((check) => ({
      id: `${week}|${check.prompt}`,
      prompt_id: check.prompt,
      checked_on: checkedOn,
      status: 'complete',
      branded: check.branded,
      answers: runsOf(check).map(metricAnswerOf),
    }));
}

/** The rows of earlier weeks as a week's verdicts read them. */
export const historyOf = (rows: readonly MetricRow[]): HistoryRow[] =>
  rows
    .filter((row) => row.grain === 'week')
    .map((row) => ({
      week: row.week,
      engine: row.engine,
      intent: row.intent,
      language: row.language,
      branded: row.branded,
      brand_id: row.brand_id,
      model_label: row.model_label,
      metric: row.metric,
      value: row.result.value,
      numerator: row.result.numerator,
      denominator: row.result.denominator,
      detail: row.detail,
    }));

/** One client's weeks, the week before first, so the second one's verdicts read it. */
export function specWeeks(client: SpecClient): SpecWeeksData {
  const [lastWeek, week] = SPEC_WEEKS;
  const index = NORTHLIGHT.projects.findIndex((project) => project.brandName === client.project);
  const project = NORTHLIGHT.projects[index]!;
  const brands = brandRefs(project, index);
  const checks = specChecks(client, project, brands);
  const prompts = new Map<string, PromptInfo>(
    project.prompts.map((prompt) => [
      prompt.text,
      {
        id: prompt.text,
        intent: prompt.intent,
        language: prompt.language,
        branded: checks.find((check) => check.prompt === prompt.text)!.branded,
      },
    ]),
  );
  const base = {
    clientBrandId: brands[0]!.id,
    // As the database lists them: by name.
    rivalBrandIds: brands
      .filter((brand) => brand.role === 'rival')
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((brand) => brand.id),
    prompts,
    noise: SPEC_NOISE,
  };
  const before = materialiseWeek({
    ...base,
    week: lastWeek,
    checks: checkInputs(checks, lastWeek),
    history: [],
  });
  const rows = materialiseWeek({
    ...base,
    week,
    checks: checkInputs(checks, week),
    history: historyOf(before),
    lastWeek: new Map(
      checks
        .filter((check) => check.week === lastWeek)
        .map((check) => [check.prompt, { headline: !check.branded, branded: check.branded }] as const),
    ),
  });
  return { client, project, brands, checks, rows: [...before, ...rows] };
}
