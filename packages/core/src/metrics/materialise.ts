import { ENGINES, type Engine } from '../scope';
import { SENTIMENT_GATE, SENTIMENTS, type GateResult } from '../extraction';
import { latestCells, rivalSummary, type StoredCell } from './cells';
import { rateVerdict, meanVerdict, NOISE_BAND_SIGMAS } from './change';
import {
  brandMentions,
  cellOf,
  clientLabel,
  clientLabelCounts,
  isGap,
  openQuestions,
  rivalLabel,
  winnerOf,
  type Cell,
} from './gaps';
import { basisOf, isValid, type MetricAnswer } from './input';
import { modelAnnotations, splitEngines, labelsByEngine } from './labels';
import { newBrandCounts, newBrandsToStore } from './new-brands';
import type { NoiseParams } from './noise';
import { dailyWindow, DAILY_WINDOW_CHECKS } from './planning';
import { sourceCounts } from './sources';
import { Z_95, changeTest, varianceOf } from './stats';
import {
  averagePosition,
  citationRate,
  citationShare,
  citedNotNamed,
  coverage,
  designEffectFor,
  mentionRate,
  phraseCounts,
  positionMoments,
  sentimentShare,
  shareOfVoice,
  sourceMix,
  SOURCE_TYPES,
  type MetricOptions,
  type SourceType,
} from './tracking';
import { numberValue, stateValue, withVerdict, type MetricBasis, type MetricValue } from './value';

/*
 * Materialisation (step 06 section 4.6): after a check closes, the `metrics` job turns a project's
 * closed checks of one week into rows: values per prompt, engine and check date, and roll-ups by
 * project, engine, intent, language and week (F2-09), with the F4 cells per check for step 11.
 * Pure, so the worker, the recompute command and the tests all produce the same rows.
 */

export const METRIC_NAMES = [
  'mention_rate',
  'share_of_voice',
  'share_of_voice_weighted',
  'average_position',
  'citation_rate',
  'citation_share',
  'sentiment_positive',
  'sentiment_neutral',
  'sentiment_negative',
  'cited_not_named',
  'coverage',
  'source_business_profile',
  'source_own',
  'source_rival',
  'source_community',
  'source_third_party',
  'cell',
  'gap_rate',
  'head_to_head',
  'client_labels',
  'open_questions',
  'new_brands',
  'model_two_labels',
  'model_label_changed',
  'branded_remarked',
  'brands_moved',
  'phrases',
  'prompt_count',
] as const;
export type MetricName = (typeof METRIC_NAMES)[number];

/** prompt: one prompt on one engine (or all engines) in one check; week: a roll-up of the week. */
export const METRIC_GRAINS = ['prompt', 'week'] as const;
export type MetricGrain = (typeof METRIC_GRAINS)[number];

/** The metrics that get a verdict against last week (F2-11). */
export const VERDICT_METRICS: ReadonlySet<MetricName> = new Set([
  'mention_rate',
  'share_of_voice',
  'average_position',
  'citation_rate',
  'citation_share',
  'sentiment_positive',
  'sentiment_neutral',
  'sentiment_negative',
]);

export interface PromptInfo {
  readonly id: string;
  readonly intent: string;
  readonly language: string;
  /** Names the client (F2-03): out of the headline numbers, in its own panel. */
  readonly branded: boolean;
  /** Daily prompts are read over their last 3 daily checks (S06-06); weekly when not given. */
  readonly schedule?: 'weekly' | 'daily';
}

export interface CheckInput {
  readonly id: string;
  readonly prompt_id: string;
  /** The day the check was scheduled for, `YYYY-MM-DD` (UTC). */
  readonly checked_on: string;
  /** Partial checks give values but no verdicts (F2-20, F7-09). */
  readonly status: 'complete' | 'partial';
  /**
   * Whether the prompt was branded when the check was opened (F2-03). Re-marking a prompt moves it
   * at its next check, so earlier weeks keep the numbers they had; without it, the prompt's own flag.
   */
  readonly branded?: boolean;
  /** Every requested answer of the check: each engine × run, missing ones included. */
  readonly answers: readonly MetricAnswer[];
}

/** Where a prompt version's checks of a week counted: in the headline numbers, the branded panel, or both. */
export interface PromptPresence {
  readonly headline: boolean;
  readonly branded: boolean;
}

/** A stored week-grain row of an earlier week, as verdicts read it. */
export interface HistoryRow {
  readonly week: string;
  readonly engine: Engine | null;
  readonly intent: string | null;
  readonly language: string | null;
  readonly branded: boolean;
  readonly brand_id: string | null;
  readonly model_label: string | null;
  readonly metric: string;
  readonly value: number | null;
  readonly numerator: number | null;
  readonly denominator: number | null;
  readonly detail: Readonly<Record<string, unknown>> | null;
}

export interface ProjectWeekInput {
  /** The week's Monday, `YYYY-MM-DD`. */
  readonly week: string;
  readonly clientBrandId: string;
  readonly rivalBrandIds: readonly string[];
  readonly prompts: ReadonlyMap<string, PromptInfo>;
  /** The project's closed checks of the week. */
  readonly checks: readonly CheckInput[];
  /**
   * Closed checks of daily prompts from the days before the week, so a daily value early in the
   * week still reads its last 3 days (S06-06). They give no rows of their own.
   */
  readonly earlier?: readonly CheckInput[];
  /** Each engine against step 05's sentiment gate; `SENTIMENT_GATE` when not given. */
  readonly sentimentGate?: Readonly<Record<Engine, GateResult>>;
  /** Week-grain rows of up to the 4 previous weeks. */
  readonly history: readonly HistoryRow[];
  /**
   * Last week's closed checks, by prompt version. A version checked both weeks that moved in or out
   * of the headline was re-marked (F2-03): the series restart, with a marker, and get no verdict.
   */
  readonly lastWeek?: ReadonlyMap<string, PromptPresence>;
  readonly noise: NoiseParams;
}

export interface MetricRow {
  readonly grain: MetricGrain;
  readonly week: string;
  readonly check_id: string | null;
  readonly checked_on: string | null;
  readonly prompt_id: string | null;
  /** Null: every engine together. */
  readonly engine: Engine | null;
  readonly intent: string | null;
  readonly language: string | null;
  readonly branded: boolean;
  /** The tracked brand the value is about; null for values about the answers themselves. */
  readonly brand_id: string | null;
  /** Set only on the rows of an engine split by model label (SP-36). */
  readonly model_label: string | null;
  readonly metric: MetricName;
  readonly result: MetricValue;
  /** The 2σ band the verdict used, when there was one. */
  readonly noise_band: number | null;
  readonly detail: Readonly<Record<string, unknown>> | null;
}

/** The identity of a series across weeks. */
export const seriesKey = (row: {
  readonly engine: Engine | null;
  readonly intent: string | null;
  readonly language: string | null;
  readonly branded: boolean;
  readonly brand_id: string | null;
  readonly model_label: string | null;
  readonly metric: string;
}): string =>
  [
    row.engine ?? '*',
    row.intent ?? '*',
    row.language ?? '*',
    row.branded ? 'branded' : 'headline',
    row.brand_id ?? '*',
    row.model_label ?? '*',
    row.metric,
  ].join('\u0000');

interface Scope {
  readonly engine: Engine | null;
  readonly intent: string | null;
  readonly language: string | null;
  readonly branded: boolean;
  readonly model_label: string | null;
}

interface TaggedAnswer {
  readonly answer: MetricAnswer;
  readonly prompt: PromptInfo;
  readonly partial: boolean;
}

const SOURCE_METRICS: Readonly<Record<SourceType, MetricName>> = {
  business_profile: 'source_business_profile',
  own: 'source_own',
  rival: 'source_rival',
  community: 'source_community',
  third_party: 'source_third_party',
};

const SENTIMENT_METRICS = {
  positive: 'sentiment_positive',
  neutral: 'sentiment_neutral',
  negative: 'sentiment_negative',
} as const satisfies Record<(typeof SENTIMENTS)[number], MetricName>;

/** Rows for one project's week: per prompt and check, and the roll-ups. */
export function materialiseWeek(input: ProjectWeekInput): MetricRow[] {
  const options: MetricOptions = { rho: input.noise.rho };
  const gate = input.sentimentGate ?? SENTIMENT_GATE;
  const client = input.clientBrandId;
  const rows: MetricRow[] = [];
  const tagged: TaggedAnswer[] = [];

  for (const { check, answers } of weekAnswers(input)) {
    const prompt = promptOfCheck(input, check);
    if (!prompt) continue;
    for (const answer of answers) tagged.push({ answer, prompt, partial: check.status === 'partial' });
  }
  const headline = tagged.filter((entry) => !entry.prompt.branded);
  const branded = tagged.filter((entry) => entry.prompt.branded);
  // Every brand's share of voice, as its answers, which settles a tie in a cell (F4-02).
  const mentions = new Map(
    brandMentions(headline.map((entry) => entry.answer)).map((brand) => [brand.key, brand.answers]),
  );
  for (const check of input.checks) {
    const prompt = promptOfCheck(input, check);
    if (!prompt) continue;
    rows.push(...promptRows(input, check, prompt, options, mentions));
  }
  const remarked = remarkedPrompts(input);

  const scopes: Scope[] = [];
  const base = { intent: null, language: null, model_label: null } as const;
  for (const engine of [null, ...ENGINES]) scopes.push({ ...base, engine, branded: false });
  for (const intent of distinct(headline.map((entry) => entry.prompt.intent)))
    scopes.push({ ...base, engine: null, intent, branded: false });
  for (const language of distinct(headline.map((entry) => entry.prompt.language)))
    scopes.push({ ...base, engine: null, language, branded: false });
  // An engine with an intent or a language, for the overview's filters (F2-12): the four tiles only.
  for (const engine of ENGINES) {
    for (const intent of distinct(headline.map((entry) => entry.prompt.intent)))
      scopes.push({ ...base, engine, intent, branded: false });
    for (const language of distinct(headline.map((entry) => entry.prompt.language)))
      scopes.push({ ...base, engine, language, branded: false });
  }
  if (branded.length > 0)
    for (const engine of [null, ...ENGINES]) scopes.push({ ...base, engine, branded: true });
  const splits = splitEngines(headline.map((entry) => entry.answer));
  for (const [engine, labels] of splits)
    for (const label of labels) scopes.push({ ...base, engine, branded: false, model_label: label });

  const history = new Map<string, HistoryRow[]>();
  for (const row of [...input.history].sort((a, b) => a.week.localeCompare(b.week))) {
    if (row.week >= input.week) continue;
    const key = seriesKey(row);
    history.set(key, [...(history.get(key) ?? []), row]);
  }

  for (const scope of scopes) {
    const inScope = (scope.branded ? branded : headline).filter(
      (entry) =>
        (scope.engine === null || entry.answer.engine === scope.engine) &&
        (scope.intent === null || entry.prompt.intent === scope.intent) &&
        (scope.language === null || entry.prompt.language === scope.language) &&
        (scope.model_label === null || entry.answer.model_label === scope.model_label),
    );
    const answers = inScope.map((entry) => entry.answer);
    const partial = inScope.some((entry) => entry.partial);
    const restart = scope.branded
      ? remarked.brandedChanged
      : remarked.left.length + remarked.joined.length > 0;
    const row = (
      metric: MetricName,
      brand_id: string | null,
      result: MetricValue,
      detail: Record<string, unknown> | null = null,
    ): void => {
      rows.push(
        withChange(input, history, answers, partial, restart, {
          grain: 'week',
          week: input.week,
          check_id: null,
          checked_on: null,
          prompt_id: null,
          ...scope,
          brand_id,
          metric,
          result,
          noise_band: null,
          detail,
        }),
      );
    };

    // No non-branded prompts at all: the headline reads so, by engine and overall (F2-04).
    if (!scope.branded && headline.length === 0) {
      if (scope.intent === null && scope.language === null)
        for (const metric of CLIENT_METRICS) row(metric, client, stateValue('no_non_branded_prompts'));
      continue;
    }
    if (answers.length === 0) continue;

    row('mention_rate', client, mentionRate(answers, client, options));
    row('share_of_voice', client, shareOfVoice(answers, client, options));
    const position = averagePosition(answers, client, options);
    row('average_position', client, position, momentsDetail(answers, client));
    row('citation_rate', client, citationRate(answers, options));
    if (scope.engine !== null && (scope.intent !== null || scope.language !== null)) continue;

    row('share_of_voice_weighted', client, shareOfVoice(answers, client, { ...options, weighted: true }));
    row('citation_share', client, citationShare(answers, options));
    const sentiments = (brand: string): void => {
      for (const sentiment of SENTIMENTS) {
        const result = gatedSentiment(answers, brand, sentiment, scope.engine, options, gate);
        row(SENTIMENT_METRICS[sentiment], brand, result.value, result.detail);
      }
    };
    sentiments(client);
    row('cited_not_named', client, citedNotNamed(answers, client, options));
    if (scope.model_label !== null) continue;

    row('coverage', null, coverage(answers));
    const basis = basisOf(answers);
    row('prompt_count', null, numberValue({ value: new Set(answers.map((a) => a.prompt_id)).size }, basis));
    const mix = sourceMix(answers);
    for (const type of SOURCE_TYPES) {
      row(
        SOURCE_METRICS[type],
        null,
        mix.total === 0
          ? stateValue('not_checked', basis)
          : numberValue(
              { value: mix.byType[type] / mix.total, numerator: mix.byType[type], denominator: mix.total },
              basis,
            ),
        type === 'third_party' ? { subtypes: mix.bySubtype } : null,
      );
    }

    // How AI describes each brand (F2-13), by engine and overall; the client's in the branded panel too.
    if (scope.intent !== null || scope.language !== null) continue;
    row('phrases', client, phrasesValue(answers, client, basis), phrasesDetail(answers, client));

    // Rivals, and the F4 summary, by engine and overall.
    if (scope.branded) continue;
    for (const rival of input.rivalBrandIds) {
      row('mention_rate', rival, mentionRate(answers, rival, options));
      row('share_of_voice', rival, shareOfVoice(answers, rival, options));
      row('average_position', rival, averagePosition(answers, rival, options), momentsDetail(answers, rival));
      sentiments(rival);
      row('phrases', rival, phrasesValue(answers, rival, basis), phrasesDetail(answers, rival));
    }
    // Every tracked brand moving the same way at once (F2-20, SP-36): most likely the engine
    // changed, not the brands. The chart marks the week, and step 14 holds alerts on it.
    const moved = partial || restart ? null : brandsMoved(input, history, answers, rows, scope.engine);
    if (moved)
      rows.push({
        grain: 'week',
        week: input.week,
        check_id: null,
        checked_on: null,
        prompt_id: null,
        ...scope,
        brand_id: null,
        metric: 'brands_moved',
        result: numberValue({ value: moved.brands.length }),
        noise_band: null,
        detail: { direction: moved.direction, brands: moved.brands },
      });
    const scoped = cellsOf(input, scope.engine, mentions);
    const cells = scoped.map((entry) => entry.cell);
    const cellBasis = basisOf(scoped.flatMap((entry) => entry.answers));
    for (const rival of input.rivalBrandIds) {
      const summary = rivalSummary(cells, rival, client);
      row('gap_rate', rival, withBasis(summary.gap_rate, cellBasis), {
        prompts: summary.gap_prompts,
        by_intent: summary.gaps_by_intent,
      });
      row('head_to_head', rival, withBasis(summary.head_to_head, cellBasis), {
        ...summary.record,
        source_types_behind_wins: {
          cells: summary.wins,
          total: summary.win_sources.total,
          sources: summary.win_sources.sources.map(({ kind, count }) => ({ kind, count })),
        },
      });
    }
    const counts = clientLabelCounts(cells, client);
    const labelled = counts.strong + counts.weak + counts.missing + counts.open;
    row(
      'client_labels',
      client,
      labelled === 0
        ? stateValue('not_checked', cellBasis)
        : numberValue(
            { value: counts.strong / labelled, numerator: counts.strong, denominator: labelled },
            cellBasis,
          ),
      { counts },
    );
    const open = openQuestions(cells);
    row(
      'open_questions',
      null,
      labelled === 0
        ? stateValue('not_checked', cellBasis)
        : numberValue(
            { value: open.length / labelled, numerator: open.length, denominator: labelled },
            cellBasis,
          ),
      {
        cells: open.map((cell) => ({
          prompt_id: cell.prompt_id,
          engine: cell.engine,
          ...(cell.state ? { state: cell.state } : {}),
        })),
      },
    );
    // The new-brand queue's names (F4-07), counted over every engine together.
    if (scope.engine !== null) continue;
    const names = newBrandCounts(answers);
    row(
      'new_brands',
      null,
      basis.n_valid === 0
        ? stateValue('not_checked', basis)
        : numberValue({ value: names.names.filter((name) => name.queued).length }, basis),
      { names: newBrandsToStore(names) },
    );
  }

  // Re-marking (F2-03): the prompts that left or joined the headline since last week.
  if (remarked.left.length + remarked.joined.length > 0)
    rows.push({
      grain: 'week',
      week: input.week,
      check_id: null,
      checked_on: null,
      prompt_id: null,
      engine: null,
      intent: null,
      language: null,
      branded: false,
      brand_id: null,
      model_label: null,
      metric: 'branded_remarked',
      result: numberValue({ value: remarked.left.length + remarked.joined.length }),
      noise_band: null,
      detail: { left: remarked.left, joined: remarked.joined },
    });

  // Model-label annotations (SP-36): two labels this week, or a change from last week.
  const previousLabels = labelsFromHistory(input);
  for (const annotation of modelAnnotations(
    labelsByEngine(headline.map((entry) => entry.answer)),
    previousLabels,
  )) {
    rows.push({
      grain: 'week',
      week: input.week,
      check_id: null,
      checked_on: null,
      prompt_id: null,
      engine: annotation.engine,
      intent: null,
      language: null,
      branded: false,
      brand_id: null,
      model_label: null,
      metric: annotation.kind === 'two_labels' ? 'model_two_labels' : 'model_label_changed',
      result: numberValue({ value: annotation.labels.length }),
      noise_band: null,
      detail: { kind: annotation.kind, labels: annotation.labels, previous: annotation.previous },
    });
  }
  return rows;
}

/** A check as the week's roll-ups pick it: which prompt, which day. */
export interface CheckOfWeek {
  readonly id: string;
  readonly prompt_id: string;
  readonly checked_on: string;
}

const checkOrder = (a: CheckOfWeek, b: CheckOfWeek): number =>
  a.checked_on.localeCompare(b.checked_on) || a.id.localeCompare(b.id);

/**
 * The checks a prompt's own row for check `end` reads, oldest first: that check, or for a daily
 * prompt its last 3 days up to and including it (S06-06). The answers screen lists the same checks'
 * answers behind a prompt's number.
 */
export function promptRowChecks<T extends CheckOfWeek>(pool: readonly T[], end: T, daily: boolean): T[] {
  if (!daily) return [end];
  return pool
    .filter(
      (check) =>
        check.prompt_id === end.prompt_id &&
        (check.checked_on < end.checked_on || (check.checked_on === end.checked_on && check.id <= end.id)),
    )
    .sort(checkOrder)
    .slice(-DAILY_WINDOW_CHECKS);
}

/** A prompt's latest check among these (the one its row of the week shows), or undefined. */
export function latestCheck<T extends CheckOfWeek>(checks: readonly T[]): T | undefined {
  return [...checks].sort(checkOrder).at(-1);
}

/** The checks of a daily prompt up to and including `end`, oldest first: its last 3 days (S06-06). */
function dailyChecksTo(input: ProjectWeekInput, end: CheckInput, withEarlier: boolean): CheckInput[] {
  const pool = withEarlier ? [...(input.earlier ?? []), ...input.checks] : input.checks;
  return promptRowChecks(pool, end, true);
}

const isDaily = (input: ProjectWeekInput, check: CheckInput): boolean =>
  input.prompts.get(check.prompt_id)?.schedule === 'daily';

/** What a check's own rows read: its answers, or for a daily prompt its last 3 days to that check. */
function answersOfCheck(input: ProjectWeekInput, check: CheckInput): readonly MetricAnswer[] {
  if (!isDaily(input, check)) return check.answers;
  return dailyWindow(dailyChecksTo(input, check, true).map((day) => day.answers));
}

/**
 * The checks a week's roll-ups read (S06-06): every check of a weekly prompt, and of a daily prompt
 * its last 3 checks of the week, oldest first. The answers screen lists the same checks' answers.
 */
export function rollupChecks<T extends CheckOfWeek>(
  checks: readonly T[],
  isDailyPrompt: (promptId: string) => boolean,
): T[] {
  const weekly: T[] = [];
  const daily = new Map<string, T[]>();
  for (const check of checks) {
    if (!isDailyPrompt(check.prompt_id)) weekly.push(check);
    else daily.set(check.prompt_id, [...(daily.get(check.prompt_id) ?? []), check]);
  }
  const days = [...daily.keys()]
    .sort()
    .flatMap((prompt) => [...(daily.get(prompt) ?? [])].sort(checkOrder).slice(-DAILY_WINDOW_CHECKS));
  return [...weekly, ...days];
}

/**
 * The answers each check gives the week's roll-ups: every check of a weekly prompt, and of a daily
 * prompt its last 3 days of the week, as runs 1 to 3, so a daily prompt weighs as much as a weekly
 * one (S06-06).
 */
function weekAnswers(input: ProjectWeekInput): { check: CheckInput; answers: readonly MetricAnswer[] }[] {
  const out: { check: CheckInput; answers: readonly MetricAnswer[] }[] = [];
  const picked = rollupChecks(input.checks, (prompt) => input.prompts.get(prompt)?.schedule === 'daily');
  const daily = new Map<string, CheckInput[]>();
  for (const check of picked) {
    if (!isDaily(input, check)) out.push({ check, answers: check.answers });
    else daily.set(check.prompt_id, [...(daily.get(check.prompt_id) ?? []), check]);
  }
  for (const days of daily.values()) {
    const window = dailyWindow(days.map((day) => day.answers));
    let offset = 0;
    for (const day of days) {
      out.push({ check: day, answers: window.slice(offset, offset + day.answers.length) });
      offset += day.answers.length;
    }
  }
  return out;
}

/**
 * A brand's sentiment share, leaving out the answers of engines that failed the sentiment gate; an
 * engine of its own that failed it reads "not checked", saying why.
 */
function gatedSentiment(
  answers: readonly MetricAnswer[],
  brand: string,
  sentiment: (typeof SENTIMENTS)[number],
  engine: Engine | null,
  options: MetricOptions,
  gate: Readonly<Record<Engine, GateResult>>,
): { readonly value: MetricValue; readonly detail: Record<string, unknown> | null } {
  // Engines that failed step 05's sentiment gate show phrases without labels (F2-13).
  const labelsHeld = (each: Engine): boolean => gate[each] === 'failed';
  if (engine !== null && labelsHeld(engine))
    return { value: stateValue('not_checked', basisOf(answers)), detail: { labels_held: [engine] } };
  const held = ENGINES.filter((each) => labelsHeld(each) && answers.some((answer) => answer.engine === each));
  if (held.length === 0) return { value: sentimentShare(answers, brand, sentiment, options), detail: null };
  const kept = answers.filter((answer) => !labelsHeld(answer.engine));
  return { value: sentimentShare(kept, brand, sentiment, options), detail: { labels_held: held } };
}

/** The number of phrases kept for a brand, or why there are none (SP-35). */
function phrasesValue(answers: readonly MetricAnswer[], brand: string, basis: MetricBasis): MetricValue {
  const named = answers.some(
    (answer) => isValid(answer) && answer.brands.some((entry) => entry.key === brand),
  );
  if (!named) return stateValue('not_mentioned', basis);
  const phrases = phraseCounts(answers, brand);
  return phrases.length === 0
    ? stateValue('not_checked', basis)
    : numberValue({ value: phrases.length }, basis);
}

const phrasesDetail = (answers: readonly MetricAnswer[], brand: string): Record<string, unknown> => ({
  phrases: phraseCounts(answers, brand),
});

/** A check's prompt, branded as it was when the check was opened. */
function promptOfCheck(input: Pick<ProjectWeekInput, 'prompts'>, check: CheckInput): PromptInfo | undefined {
  const prompt = input.prompts.get(check.prompt_id);
  if (!prompt || check.branded === undefined || check.branded === prompt.branded) return prompt;
  return { ...prompt, branded: check.branded };
}

/** Where each prompt version's checks of the week counted. */
export function presenceOf(input: Pick<ProjectWeekInput, 'prompts' | 'checks'>): Map<string, PromptPresence> {
  const presence = new Map<string, PromptPresence>();
  for (const check of input.checks) {
    const branded = promptOfCheck(input, check)?.branded;
    if (branded === undefined) continue;
    const known = presence.get(check.prompt_id) ?? { headline: false, branded: false };
    presence.set(check.prompt_id, {
      headline: known.headline || !branded,
      branded: known.branded || branded,
    });
  }
  return presence;
}

/**
 * The prompt versions checked both last week and this week that left or joined the headline, and
 * whether the branded panel's prompts changed the same way (F2-03). Pausing, adding or editing a
 * prompt does not count: an edit is a new version.
 */
function remarkedPrompts(input: ProjectWeekInput): {
  readonly left: string[];
  readonly joined: string[];
  readonly brandedChanged: boolean;
} {
  const left: string[] = [];
  const joined: string[] = [];
  let brandedChanged = false;
  if (!input.lastWeek) return { left, joined, brandedChanged };
  for (const [promptId, now] of [...presenceOf(input)].sort(([a], [b]) => a.localeCompare(b))) {
    const before = input.lastWeek.get(promptId);
    if (!before) continue;
    if (before.headline && !now.headline) left.push(promptId);
    if (!before.headline && now.headline) joined.push(promptId);
    if (before.branded !== now.branded) brandedChanged = true;
  }
  return { left, joined, brandedChanged };
}

/** The client metrics of every headline roll-up. */
const CLIENT_METRICS: readonly MetricName[] = [
  'mention_rate',
  'share_of_voice',
  'share_of_voice_weighted',
  'average_position',
  'citation_rate',
  'citation_share',
  'sentiment_positive',
  'sentiment_neutral',
  'sentiment_negative',
  'cited_not_named',
];

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

const momentsDetail = (answers: readonly MetricAnswer[], key: string): Record<string, number> => {
  const moments = positionMoments(answers, key);
  return { sum_sq: moments.sum_sq };
};

/** Per prompt, engine and check date: the client's values, coverage, and the F4 cell. */
function promptRows(
  input: ProjectWeekInput,
  check: CheckInput,
  prompt: PromptInfo,
  options: MetricOptions,
  mentions: ReadonlyMap<string, number>,
): MetricRow[] {
  const client = input.clientBrandId;
  const rows: MetricRow[] = [];
  const own = answersOfCheck(input, check);
  for (const engine of [null, ...ENGINES]) {
    const answers = engine === null ? own : own.filter((answer) => answer.engine === engine);
    if (answers.length === 0) continue;
    const row = (
      metric: MetricName,
      brand_id: string | null,
      result: MetricValue,
      detail: Record<string, unknown> | null = null,
    ): MetricRow => ({
      grain: 'prompt',
      week: input.week,
      check_id: check.id,
      checked_on: check.checked_on,
      prompt_id: prompt.id,
      engine,
      intent: prompt.intent,
      language: prompt.language,
      branded: prompt.branded,
      brand_id,
      model_label: null,
      metric,
      result,
      noise_band: null,
      detail,
    });
    rows.push(
      row('mention_rate', client, mentionRate(answers, client, options)),
      row('share_of_voice', client, shareOfVoice(answers, client, options)),
      row(
        'average_position',
        client,
        averagePosition(answers, client, options),
        momentsDetail(answers, client),
      ),
      row('citation_rate', client, citationRate(answers, options)),
      row('coverage', null, coverage(answers)),
    );
    if (engine === null) continue;
    const cell = cellOf(prompt.id, engine, answers, mentions);
    rows.push(
      row('cell', null, withBasis(cellValue(cell), basisOf(answers)), cellDetail(input, cell, answers)),
    );
  }
  return rows;
}

/** Gives a value computed from cells or counts the basis of the answers behind it (DR-02). */
const withBasis = (result: MetricValue, basis: MetricBasis): MetricValue => ({ ...result, ...basis });

/** A cell's row value: its valid runs, or its state. */
function cellValue(cell: Cell): MetricValue {
  return cell.state ? stateValue(cell.state) : numberValue({ value: cell.runs });
}

/** What step 11 reads from a cell: every brand's presence, the winner, the labels and the sources. */
function cellDetail(
  input: ProjectWeekInput,
  cell: Cell,
  answers: readonly MetricAnswer[],
): Record<string, unknown> {
  const client = input.clientBrandId;
  const winner = winnerOf(cell);
  return {
    runs: cell.runs,
    brands: cell.brands.map((brand) => ({
      key: brand.key,
      brand_id: brand.brand_id,
      name: brand.name,
      role: brand.role,
      k: brand.k,
      average_position: brand.average_position,
      week_mentions: brand.week_mentions,
    })),
    winners: winner?.brands.map((brand) => brand.key) ?? [],
    shared: winner?.shared ?? false,
    client_label: clientLabel(cell, client),
    rival_labels: Object.fromEntries(
      input.rivalBrandIds.map((rival) => [rival, rivalLabel(cell, rival, client)]),
    ),
    gaps: input.rivalBrandIds.filter((rival) => isGap(cell, rival, client)),
    sources: sourceCounts(answers),
  };
}

/**
 * One cell per non-branded prompt and engine (one engine, or every engine), from the latest closed
 * check of each prompt in the week, with the answers behind it.
 */
function cellsOf(
  input: ProjectWeekInput,
  engine: Engine | null,
  mentions: ReadonlyMap<string, number>,
): { readonly cell: StoredCell; readonly answers: readonly MetricAnswer[] }[] {
  const checks = input.checks.flatMap((check) => {
    const prompt = promptOfCheck(input, check);
    return prompt?.branded === false
      ? [{ prompt_id: check.prompt_id, check_id: check.id, checked_on: check.checked_on, check, prompt }]
      : [];
  });
  const cells: { cell: StoredCell; answers: MetricAnswer[] }[] = [];
  for (const { check, prompt } of latestCells(checks).sort((a, b) =>
    a.prompt_id.localeCompare(b.prompt_id),
  )) {
    const own = answersOfCheck(input, check);
    for (const each of engine === null ? ENGINES : [engine]) {
      const answers = own.filter((answer) => answer.engine === each);
      if (answers.length === 0) continue;
      cells.push({
        cell: {
          ...cellOf(check.prompt_id, each, answers, mentions),
          check_id: check.id,
          checked_on: check.checked_on,
          intent: prompt.intent,
          language: prompt.language,
          branded: false,
          sources: sourceCounts(answers),
        },
        answers,
      });
    }
  }
  return cells;
}

/** Last week's disclosed labels per engine, read from its stored rows. */
function labelsFromHistory(input: ProjectWeekInput): Map<Engine, string[]> {
  const weeks = input.history.map((row) => row.week).filter((week) => week < input.week);
  const last = weeks.sort().at(-1);
  const labels = new Map<Engine, string[]>();
  if (!last) return labels;
  for (const row of input.history) {
    if (row.week !== last || row.metric !== 'coverage' || row.engine === null || row.branded) continue;
    if (row.intent !== null || row.language !== null || row.model_label !== null) continue;
    const listed = row.detail?.labels;
    if (Array.isArray(listed))
      labels.set(row.engine, listed.filter((l): l is string => typeof l === 'string').sort());
  }
  return labels;
}

/** Adds last week's comparison: the verdict, and the band it used (F2-11, section 4.7). */
function withChange(
  input: ProjectWeekInput,
  history: ReadonlyMap<string, readonly HistoryRow[]>,
  answers: readonly MetricAnswer[],
  partial: boolean,
  restart: boolean,
  row: MetricRow,
): MetricRow {
  // Coverage rows carry the week's disclosed labels, so next week can see a change of model.
  if (row.metric === 'coverage' && row.engine !== null) {
    const labels = labelsByEngine(answers).get(row.engine) ?? [];
    return { ...row, detail: { ...(row.detail ?? {}), labels } };
  }
  if (!VERDICT_METRICS.has(row.metric) || row.result.value === null || partial) return row;
  const past = (history.get(seriesKey(row)) ?? []).filter((entry) => entry.value !== null);
  const last = past.at(-1);
  const sigma = input.noise.sigma(row.engine ?? 'all', row.metric);
  const band = sigma === null ? null : NOISE_BAND_SIGMAS * sigma;
  const lastWeek = previousWeek(input.week);
  // A series that restarts this week, because prompts were re-marked, has nothing to compare with.
  if (!last || last.week !== lastWeek || restart)
    return { ...row, result: withVerdict(row.result, 'baseline'), noise_band: band };
  const deff = designEffectFor(answers, input.noise.rho);
  const values = past.slice(-4).map((entry) => entry.value ?? 0);
  if (row.metric === 'average_position') {
    const current = {
      count: row.result.denominator ?? 0,
      sum: row.result.numerator ?? 0,
      sum_sq: sumSq(row.detail),
    };
    const before = { count: last.denominator ?? 0, sum: last.numerator ?? 0, sum_sq: sumSq(last.detail) };
    if (current.count === 0 || before.count === 0) return row;
    const verdict = meanVerdict({ current, previous: before, deff, history: values, sigma });
    return { ...row, result: withVerdict(row.result, verdict.verdict), noise_band: band };
  }
  const current = { x: row.result.numerator ?? 0, n: row.result.denominator ?? 0 };
  const before = { x: last.numerator ?? 0, n: last.denominator ?? 0 };
  if (current.n <= 0 || before.n <= 0) return row;
  const verdict = rateVerdict({ current, previous: before, deff, history: values, sigma });
  return { ...row, result: withVerdict(row.result, verdict.verdict), noise_band: band };
}

/** "Every brand moved" needs the client and at least one rival: one brand alone says nothing about the engine. */
export const BRANDS_MOVED_MIN_BRANDS = 2;

export interface BrandsMoved {
  readonly direction: 'up' | 'down';
  /** Each tracked brand's mention rate last week and this week, as fractions. */
  readonly brands: readonly {
    readonly brand_id: string;
    readonly previous: number;
    readonly value: number;
  }[];
}

/**
 * Whether every tracked brand's mention rate moved the same way this week on one engine (or all
 * together), each by more than chance: the verdict's own test, z_eff > 1.96 with the design
 * effect, whether or not σ is known yet (F2-20, SP-36; decision S08-11). Null when a brand moved
 * the other way or within chance, or has nothing to compare with.
 */
export function brandsMoved(
  input: ProjectWeekInput,
  history: ReadonlyMap<string, readonly HistoryRow[]>,
  answers: readonly MetricAnswer[],
  rows: readonly MetricRow[],
  engine: Engine | null,
): BrandsMoved | null {
  const tracked = [input.clientBrandId, ...input.rivalBrandIds];
  if (tracked.length < BRANDS_MOVED_MIN_BRANDS) return null;
  const deff = designEffectFor(answers, input.noise.rho);
  const lastWeek = previousWeek(input.week);
  const brands: { brand_id: string; previous: number; value: number }[] = [];
  let up = 0;
  for (const brand of tracked) {
    const row = rows.find(
      (candidate) =>
        candidate.grain === 'week' &&
        candidate.week === input.week &&
        candidate.metric === 'mention_rate' &&
        candidate.brand_id === brand &&
        candidate.engine === engine &&
        candidate.intent === null &&
        candidate.language === null &&
        candidate.model_label === null &&
        !candidate.branded,
    );
    if (!row || row.result.value === null) return null;
    const last = (history.get(seriesKey(row)) ?? []).filter((entry) => entry.value !== null).at(-1);
    if (!last || last.week !== lastWeek) return null;
    const before = { x: last.numerator ?? 0, n: last.denominator ?? 0 };
    const now = { x: row.result.numerator ?? 0, n: row.result.denominator ?? 0 };
    const test = changeTest(before, now, deff);
    if (!test || test.z_eff <= Z_95) return null;
    if (test.delta > 0) up += 1;
    brands.push({ brand_id: brand, previous: before.x / before.n, value: now.x / now.n });
  }
  if (up !== 0 && up !== brands.length) return null;
  return { direction: up === 0 ? 'down' : 'up', brands };
}

const sumSq = (detail: Readonly<Record<string, unknown>> | null): number => {
  const value = detail?.sum_sq;
  return typeof value === 'number' ? value : 0;
};

/** The Monday before a `YYYY-MM-DD` Monday. */
export function previousWeek(week: string): string {
  const date = new Date(`${week}T00:00:00Z`);
  return new Date(date.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
}

/** For tests and screens: the spread of positions behind an average-position row. */
export function positionSpread(row: Pick<MetricRow, 'result' | 'detail'>): number | null {
  const count = row.result.denominator ?? 0;
  if (count < 2) return null;
  return Math.sqrt(varianceOf({ count, sum: row.result.numerator ?? 0, sum_sq: sumSq(row.detail) }));
}
