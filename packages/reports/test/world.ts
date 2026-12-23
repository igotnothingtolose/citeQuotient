import {
  addDays,
  dayStart,
  ENGINES,
  materialiseWeek,
  metricAnswerOf,
  presenceOf,
  weekKey,
  type CheckInput,
  type Engine,
  type HistoryRow,
  type Language,
  type MetricRow,
  type NoiseParams,
  type PromptInfo,
  type PromptPresence,
  type ReportPeriod,
  type Sentiment,
  type StoredClaim,
} from '@cq/core';
import type { MonthlyInput, ReportCheck, ReportFix, ReportRun, WeeklyInput } from '../src';

/*
 * A small project's checks, answer by answer, and the rows the metrics job makes of them: what the
 * worker hands a report. The numbers a test expects are counted by hand from what it says here.
 */

export const CORVANA = 'c0000000-0000-4000-8000-000000000001';
export const PIPELOOP = 'c0000000-0000-4000-8000-000000000002';
export const BRISKLY = 'c0000000-0000-4000-8000-000000000003';
const NAMES: Readonly<Record<string, string>> = {
  [CORVANA]: 'Corvana',
  [PIPELOOP]: 'PipeLoop',
  [BRISKLY]: 'Briskly',
};

export interface Asked {
  readonly id: string;
  readonly text: string;
  readonly language?: Language;
  /** Names the client: always, or from some day on, when somebody marked it so (F2-03). */
  readonly branded?: boolean | ((day: string) => boolean);
  readonly daily?: boolean;
}

const brandedOn = ({ branded = false }: Asked, day: string): boolean =>
  typeof branded === 'function' ? branded(day) : branded;

export interface RunAt {
  readonly question: Asked;
  /** Its place in the list of questions, from 0. */
  readonly index: number;
  readonly day: string;
  readonly engine: Engine;
  readonly run: number;
}

/** What one answer says; nothing named and nothing cited unless given. */
export interface Said {
  /** The client's place in the answer. */
  readonly place?: number;
  readonly rivals?: readonly string[];
  readonly sentiment?: Sentiment | null;
  readonly phrases?: readonly string[];
  readonly cites?: readonly string[];
  readonly claims?: readonly StoredClaim[];
  readonly model?: string | null;
  /** No answer came back. */
  readonly missing?: boolean;
}

export const oldPrice = (value = '₹499 a month'): StoredClaim => ({
  fact_field: 'price',
  claimed_value: value,
  contradicts: true,
  quote: `Corvana starts at ${value}.`,
});

const siteOf = (url: string): string => new URL(url).hostname.replace(/^www\./, '');

function storedRun(at: RunAt, said: Said): ReportRun {
  const named = [
    ...(said.place === undefined ? [] : [{ id: CORVANA, position: said.place }]),
    ...(said.rivals ?? []).map((id, index) => ({
      id,
      position: said.place !== undefined && said.place <= index + 1 ? index + 2 : index + 1,
    })),
  ].sort((a, b) => a.position - b.position);
  return {
    prompt_id: at.question.id,
    engine: at.engine,
    run: at.run,
    status: said.missing ? null : 'ok',
    model_label: said.model === undefined ? (at.engine === 'chatgpt' ? 'gpt-6' : null) : said.model,
    link_id: said.missing ? null : `${at.question.id}/${at.day}/${at.engine}/${at.run}`,
    claims: said.missing ? [] : (said.claims ?? []),
    extraction: said.missing
      ? null
      : {
          status: 'complete',
          brands: named.map(({ id, position }) => ({
            position,
            brand_id: id,
            name: NAMES[id] ?? id,
            role: id === CORVANA ? 'client' : 'rival',
            first_offset: position,
            mention_count: 1,
            spans: [],
            sentiment: said.sentiment === undefined ? 'neutral' : said.sentiment,
            phrases: id === CORVANA ? (said.phrases ?? []) : [],
            found_by: 'both',
          })),
          citations: (said.cites ?? []).map((url, index) => ({
            position: index + 1,
            kind: 'website',
            title: null,
            url,
            source_url: null,
            host: siteOf(url),
            site: siteOf(url),
            class: siteOf(url) === 'corvana.com' ? 'own' : 'third_party',
            brand_id: siteOf(url) === 'corvana.com' ? CORVANA : null,
            subtype: null,
            by: siteOf(url) === 'corvana.com' ? 'own_domain' : 'default',
            review_brand_ids: null,
          })),
        },
  };
}

/** Normal swing as the 4-week repeat would have measured it; without it a clear move has no verdict (S06-05). */
export const MEASURED: NoiseParams = {
  rho: {},
  sigma: (_engine, metric) => (metric === 'average_position' ? 0.2 : 0.012),
};

export interface World {
  readonly questions: readonly Asked[];
  readonly checks: readonly ReportCheck[];
  readonly rows: readonly MetricRow[];
  readonly checkedOn: ReadonlyMap<string, string>;
}

/** Asks every question on every day, on four engines, three times (once for a daily one). */
export function world(
  questions: readonly Asked[],
  days: readonly string[],
  say: (at: RunAt) => Said,
  noise: NoiseParams = MEASURED,
): World {
  const checks = days.flatMap((day) =>
    questions.map((question, index): ReportCheck => {
      const runs = question.daily ? [1] : [1, 2, 3];
      return {
        id: `${question.id}/${day}`,
        prompt_id: question.id,
        checked_on: day,
        daily: question.daily ?? false,
        branded: brandedOn(question, day),
        answers: ENGINES.flatMap((engine) =>
          runs.map((run) => {
            const at: RunAt = { question, index, day, engine, run };
            return storedRun(at, say(at));
          }),
        ),
      };
    }),
  );
  return { questions, checks, ...weeksOf(questions, checks, noise) };
}

/** The rows the metrics job stores, one week after another. */
function weeksOf(
  questions: readonly Asked[],
  checks: readonly ReportCheck[],
  noise: NoiseParams,
): Pick<World, 'rows' | 'checkedOn'> {
  const prompts = new Map<string, PromptInfo>(
    questions.map((question) => [
      question.id,
      {
        id: question.id,
        intent: 'discovery',
        language: question.language ?? 'en',
        branded: brandedOn(question, '9999-12-31'),
        schedule: question.daily ? 'daily' : 'weekly',
      },
    ]),
  );
  const weekOf = (check: ReportCheck): string => weekKey(dayStart(check.checked_on));
  const weeks = [...new Set(checks.map(weekOf))].sort();
  const rows: MetricRow[] = [];
  const checkedOn = new Map<string, string>();
  let lastWeek: { readonly week: string; readonly presence: Map<string, PromptPresence> } | null = null;
  for (const week of weeks) {
    const own: CheckInput[] = checks
      .filter((check) => weekOf(check) === week)
      .map(({ answers, ...check }) => ({
        ...check,
        status: 'complete',
        answers: answers.map(metricAnswerOf),
      }));
    const recent = addDays(week, -28);
    rows.push(
      ...materialiseWeek({
        week,
        clientBrandId: CORVANA,
        rivalBrandIds: [PIPELOOP, BRISKLY],
        prompts,
        checks: own,
        history: rows
          .filter((row) => row.grain === 'week' && row.week >= recent)
          .map(({ result, ...row }): HistoryRow => ({
            ...row,
            value: result.value,
            numerator: result.numerator,
            denominator: result.denominator,
          })),
        ...(lastWeek?.week === addDays(week, -7) ? { lastWeek: lastWeek.presence } : {}),
        noise,
      }),
    );
    checkedOn.set(
      week,
      own
        .map((check) => check.checked_on)
        .sort()
        .at(-1) ?? week,
    );
    lastWeek = { week, presence: presenceOf({ prompts, checks: own }) };
  }
  return { rows, checkedOn };
}

const within = (period: Pick<ReportPeriod, 'from' | 'to'>) => (check: ReportCheck) =>
  check.checked_on >= period.from && check.checked_on < period.to;

const shared = (made: World) =>
  ({
    soFar: false,
    project: { name: 'Corvana CRM', market: 'IN', device: 'desktop' },
    client: { id: CORVANA, short: 'Corvana' },
    questions: made.questions.map(({ id, text, language = 'en' }) => ({ id, text, language })),
    rows: made.rows,
    checkedOn: made.checkedOn,
    fixes: [] as readonly ReportFix[],
  }) as const;

export const NOVEMBER: ReportPeriod = { kind: 'monthly', from: '2026-11-01', to: '2026-12-01' };
export const OCTOBER = { from: '2026-10-01', to: '2026-11-01' };
export const LAST_WEEK_OF_NOVEMBER: ReportPeriod = { kind: 'weekly', from: '2026-11-23', to: '2026-11-30' };

/** What the worker hands over for November, unless told otherwise. */
export const monthOf = (made: World, over: Partial<MonthlyInput> = {}): MonthlyInput => ({
  ...shared(made),
  period: NOVEMBER,
  madeAt: new Date('2026-12-01T01:30:00Z'),
  rivals: [
    { id: PIPELOOP, name: 'PipeLoop' },
    { id: BRISKLY, name: 'Briskly' },
  ],
  checks: made.checks.filter(within(NOVEMBER)),
  before: made.checks.filter(within(OCTOBER)),
  facts: true,
  ...over,
});

export const weekOf = (made: World, over: Partial<WeeklyInput> = {}): WeeklyInput => ({
  ...shared(made),
  period: LAST_WEEK_OF_NOVEMBER,
  madeAt: new Date('2026-11-30T01:30:00Z'),
  liveView: null,
  ...over,
});

/** Every Thursday from the first day to the last. */
export function thursdays(first: string, last: string): string[] {
  const days: string[] = [];
  for (let day = first; day <= last; day = addDays(day, 7)) days.push(day);
  return days;
}

export const questions = (count: number, extra: Partial<Asked> = {}): Asked[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `q${index + 1}`,
    text: `Question ${index + 1}`,
    ...extra,
  }));

export const fix = (over: Partial<ReportFix> = {}): ReportFix => ({
  title: 'Get listed on “Top 10 CRM tools”',
  status: 'done',
  owner: 'Agency',
  due_on: null,
  done_at: '2026-11-10T09:00:00.000Z',
  won_at: null,
  questions: 3,
  evidence: null,
  ...over,
});
