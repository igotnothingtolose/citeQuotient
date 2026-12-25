import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_NOISE,
  ENGINES,
  addDays,
  dayStart,
  materialiseWeek,
  storedCellOf,
  weekKey,
  type AlertCadence,
  type CheckInput,
  type Engine,
  type HistoryRow,
  type MetricAnswer,
  type MetricBrand,
  type MetricRow,
  type NoiseParams,
  type PromptInfo,
} from '@cq/core';
import { sovReadings, type CheckToJudge } from '../src';

/**
 * A small world for the rules: answers go through the real metric layer, and the rules read the rows it
 * stores, as they do in the worker.
 */

export const PROJECT = { id: '0a000000-0000-4000-8000-000000000001', name: 'Corvana CRM' };
export const WORKSPACE = '0b000000-0000-4000-8000-000000000001';
export const PLACE = { workspace: WORKSPACE, project: PROJECT };
export const CLIENT = { id: 'b-corvana', name: 'Corvana' };
export const PIPELOOP = { id: 'b-pipeloop', name: 'PipeLoop' };
export const BRISKLY = { id: 'b-briskly', name: 'Briskly' };
export const RIVALS = [PIPELOOP, BRISKLY];
/** The Monday of the week the samples are about. */
export const WEEK = '2026-11-30';
export const weekBefore = (weeks: number): string => addDays(WEEK, -7 * weeks);

const BRANDS = [CLIENT, PIPELOOP, BRISKLY];
const RUNS = [1, 2, 3];

export const named = (id: string, position: number): MetricBrand => {
  const brand = BRANDS.find((each) => each.id === id);
  return {
    key: id,
    brand_id: brand?.id ?? null,
    name: brand?.name ?? id.replace(/^name:/, ''),
    role: id === CLIENT.id ? 'client' : brand ? 'rival' : 'unknown',
    position,
    sentiment: null,
  };
};

export const answer = (over: Partial<MetricAnswer> = {}): MetricAnswer => ({
  prompt_id: 'p1',
  engine: 'chatgpt',
  run: 1,
  status: 'ok',
  extraction: 'complete',
  model_label: null,
  brands: [],
  citations: [],
  new_brands: [],
  ...over,
});

export const promptIds = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `p${String(index + 1).padStart(2, '0')}`);

/** Every run of some prompts on some engines; `brands` says whom each answer names, by its number. */
export function answersOf(
  prompts: readonly string[],
  engines: readonly Engine[],
  make: (at: { index: number; prompt: number; engine: Engine; run: number }) => Partial<MetricAnswer>,
  runs: readonly number[] = RUNS,
): MetricAnswer[] {
  const out: MetricAnswer[] = [];
  for (const engine of engines)
    for (const run of runs)
      prompts.forEach((prompt_id, prompt) => {
        out.push(
          answer({
            prompt_id,
            engine,
            run,
            ...make({ index: out.length, prompt, engine, run }),
          }),
        );
      });
  return out;
}

/** One check of every prompt: a week's, or a day's. */
export interface Round {
  readonly on: string;
  readonly answers: readonly MetricAnswer[];
  /** Prompts whose check came in partial. */
  readonly partial?: readonly string[];
}

export const checkId = (prompt: string, on: string): string => `c-${prompt}-${on}`;

/**
 * Weeks already computed in this file, by everything they are made from. Most tests share the weeks before
 * the one they are about, and each week costs thousands of resamples.
 */
const computed = new Map<string, readonly MetricRow[]>();

/** The rows the metrics job stores for these rounds, week by week, each reading the weeks before it. */
export function storedRows(
  rounds: readonly Round[],
  cadence: AlertCadence,
  noise = DEFAULT_NOISE,
): MetricRow[] {
  const checks = rounds.map((round) =>
    [...new Set(round.answers.map((each) => each.prompt_id))].map((prompt_id): CheckInput => ({
      id: checkId(prompt_id, round.on),
      prompt_id,
      checked_on: round.on,
      status: round.partial?.includes(prompt_id) ? 'partial' : 'complete',
      answers: round.answers.filter((each) => each.prompt_id === prompt_id),
    })),
  );
  const prompts = new Map<string, PromptInfo>(
    checks
      .flat()
      .map((check) => [
        check.prompt_id,
        { id: check.prompt_id, intent: 'discovery', language: 'en', branded: false, schedule: cadence },
      ]),
  );
  const rows: MetricRow[] = [];
  const weeks = [...new Set(rounds.map((round) => weekKey(dayStart(round.on))))].sort();
  let made = JSON.stringify([
    cadence,
    ENGINES.map((engine) => noise.sigma(engine, 'share_of_voice')),
    noise.rho,
  ]);
  for (const week of weeks) {
    const own = checks.flat().filter((check) => weekKey(dayStart(check.checked_on)) === week);
    made = createHash('sha256').update(made).update(week).update(JSON.stringify(own)).digest('hex');
    const known = computed.get(made);
    if (known) {
      rows.push(...known);
      continue;
    }
    const history: HistoryRow[] = rows
      .filter((row) => row.grain === 'week')
      .map((row) => ({
        ...row,
        value: row.result.value,
        numerator: row.result.numerator,
        denominator: row.result.denominator,
      }));
    const stored = materialiseWeek({
      week,
      clientBrandId: CLIENT.id,
      rivalBrandIds: RIVALS.map((rival) => rival.id),
      prompts,
      checks: own,
      earlier: checks
        .flat()
        .filter((check) => check.checked_on < week && check.checked_on >= addDays(week, -3)),
      history,
      noise,
    });
    computed.set(made, stored);
    rows.push(...stored);
  }
  return rows;
}

export const noiseOf = (sigmaPoints: number | null): NoiseParams => ({
  rho: {},
  sigma: () => (sigmaPoints === null ? null : sigmaPoints / 100),
});

/** What the worker hands the rules for the last of these rounds. */
export function checkToJudge(
  rounds: readonly Round[],
  over: Partial<CheckToJudge> & { readonly sigmaPoints?: number | null } = {},
): CheckToJudge {
  const { sigmaPoints = 2, ...rest } = over;
  const cadence = rest.cadence ?? 'weekly';
  const noise = noiseOf(sigmaPoints);
  const rows = storedRows(rounds, cadence, noise);
  const last = rounds.at(-1)?.on ?? WEEK;
  const partial = new Set(
    rounds.flatMap((round) => (round.partial ?? []).map((prompt) => checkId(prompt, round.on))),
  );
  const cells = rows.flatMap((row) => storedCellOf(row) ?? []);
  const before = rounds.at(cadence === 'weekly' ? -2 : -7)?.on;
  return {
    project: PROJECT,
    client: CLIENT,
    rivals: RIVALS,
    brands: BRANDS.map((brand) => ({ ...brand, aliases: [] })),
    ignored: [],
    cadence,
    check: cadence === 'weekly' ? weekKey(dayStart(last)) : last,
    on: last,
    both: false,
    rules: { sov_drop: true, new_rival: true, wrong_fact: true },
    noise,
    readings: sovReadings(rows, CLIENT.id, partial),
    cells: cells.filter((cell) => cell.checked_on === last),
    cells_before: cells.filter((cell) => cell.checked_on === before),
    week_rows: rows.filter((row) => row.grain === 'week'),
    partial: Boolean(rounds.at(-1)?.partial?.length),
    partial_weeks: [
      ...new Set(rounds.filter((round) => round.partial?.length).map(({ on }) => weekKey(dayStart(on)))),
    ],
    claims: [],
    sheet: [],
    ...rest,
  };
}

/**
 * Answers on one engine with exactly `mentions` of the client among `of` brand mentions: 25 prompts asked
 * 3 times give 75 answers, the client in the first ones and rivals filling up the rest.
 */
export function shareAnswers(
  engine: Engine,
  share: { readonly mentions: number; readonly of: number },
  over: {
    readonly prompts?: number;
    readonly others?: (at: { index: number; prompt: number }) => string[];
  } = {},
): MetricAnswer[] {
  const prompts = promptIds(over.prompts ?? 25);
  const total = prompts.length * RUNS.length;
  const others = over.others ?? (({ index }) => [PIPELOOP.id, BRISKLY.id, `name:other${index % 7}`]);
  const lists = Array.from({ length: total }, (_, index) => [
    ...(index < share.mentions ? [CLIENT.id] : []),
    ...others({ index, prompt: index % prompts.length }),
  ]);
  let mentions = lists.reduce((sum, list) => sum + list.length, 0);
  // Trim or pad with names nobody tracks until the mentions add up.
  for (let index = total - 1; mentions > share.of && index >= 0; index -= 1) {
    const list = lists[index]!;
    const at = list.findLastIndex((key) => key.startsWith('name:'));
    if (at < 0) continue;
    list.splice(at, 1);
    mentions -= 1;
  }
  for (let index = 0; mentions < share.of; index = (index + 1) % total) {
    lists[index]!.push(`name:pad${lists[index]!.length}`);
    mentions += 1;
  }
  if (mentions !== share.of) throw new Error(`cannot make ${share.of} mentions`);
  return answersOf(prompts, [engine], ({ index }) => ({
    brands: lists[index]!.map((key, at) => named(key, at + 1)),
  }));
}

export interface AlertExample {
  readonly id: string;
  readonly input: Record<string, unknown>;
  readonly expected: string;
}

const EXAMPLES = path.join(import.meta.dirname, '../../../fixtures/spec-examples/f7-alerts.json');

/** One of the requirements' sample alerts. */
export function sampleAlert<Input>(id: string): { readonly input: Input; readonly expected: string } {
  const { examples } = JSON.parse(readFileSync(EXAMPLES, 'utf8')) as { examples: AlertExample[] };
  const found = examples.find((example) => example.id === id);
  if (!found) throw new Error(`no sample ${id}`);
  return { input: found.input as Input, expected: found.expected };
}

export { ENGINES };
