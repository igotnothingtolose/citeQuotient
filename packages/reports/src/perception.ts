import {
  brandOverPeriod,
  claimKey,
  claimStories,
  dayStart,
  ENGINE_LABELS,
  FACT_FIELD_LABELS,
  formatMetric,
  mentionRate,
  metricAnswerOf,
  isValid,
  ownCitedPages,
  periodAnswers,
  periodValue,
  formatCount,
  formatRange,
  type ClaimStory,
  type MetricAnswer,
} from '@cq/core';
import { listWords } from '@cq/audit';
import { compared, figureOf } from './figures';
import type { MonthlyInput, ReportCheck, ReportRun } from './input';
import type { BrandedBlock, BrandLine, CitedBlock, WrongFactLine } from './report';
import { addressWords, shortDay } from './words';

/*
 * The report's third page (F6-04): how AI describes each brand, what it says when a question names the
 * client, and which of the client's pages it cites. The questions that name the client stand apart
 * from everything else, because naming a brand all but guarantees a mention (F2-04, F6-05).
 */

/** Phrases quoted for each brand. */
export const PHRASES_SHOWN = 2;
/** The client's most cited pages listed. */
export const PAGES_SHOWN = 3;
/** Wrong facts listed. */
export const WRONG_SHOWN = 3;

/** A period's runs with the day each was asked on, in the runs its totals count (S06-06). */
const countedRuns = (checks: readonly ReportCheck[]): (ReportRun & { readonly at: Date })[] =>
  periodAnswers(
    checks.map((check) => ({
      ...check,
      answers: check.answers.map((run) => ({ ...run, at: dayStart(check.checked_on) })),
    })),
  );

// Every brand -------------------------------------------------------------------------------------

export function brandLines(
  input: Pick<MonthlyInput, 'client' | 'rivals' | 'rho'>,
  answers: readonly MetricAnswer[],
): { readonly lines: BrandLine[]; readonly note: string } {
  const brands = [
    { id: input.client.id, name: input.client.short, client: true },
    ...input.rivals.map((rival) => ({ ...rival, client: false })),
  ].map((brand) => ({
    ...brand,
    over: brandOverPeriod(answers, brand.id, { phrases: PHRASES_SHOWN, rho: input.rho }),
  }));
  const held = [...new Set(brands.flatMap((brand) => brand.over.labels_held))];
  return {
    lines: brands
      .sort(
        (a, b) =>
          (b.over.share_of_voice.value ?? 0) - (a.over.share_of_voice.value ?? 0) ||
          Number(b.client) - Number(a.client) ||
          a.name.localeCompare(b.name),
      )
      .map(({ name, client, over }) => ({
        name,
        client,
        share: figureOf('share_of_voice', over.share_of_voice),
        positive: figureOf('sentiment_positive', over.positive, 0),
        phrases: over.phrases,
      })),
    note: [
      'Positive is the share of a brand’s mentions that speak well of it. The number after a phrase counts the answers that use it.',
      ...(held.length === 0
        ? []
        : [
            `Positive leaves out ${listWords(held.map((engine) => ENGINE_LABELS[engine]))}, where tone is not read reliably enough yet.`,
          ]),
    ].join(' '),
  };
}

// The questions that name the client ----------------------------------------------------------------

export function brandedBlock(input: MonthlyInput): BrandedBlock | null {
  const branded = (checks: readonly ReportCheck[]) => checks.filter((check) => check.branded);
  const checks = branded(input.checks);
  if (checks.length === 0) return null;
  const asked = new Set(checks.map((check) => check.prompt_id));
  const answers = periodAnswers(checks).map(metricAnswerOf);
  const named = mentionRate(answers, input.client.id, { rho: input.rho, bootstrap: false });
  const over = brandOverPeriod(answers, input.client.id, { phrases: PHRASES_SHOWN, rho: input.rho });
  return {
    questions: input.questions
      .filter((question) => asked.has(question.id))
      .map(({ text, language }) => ({ text, language })),
    named: {
      text:
        named.value === null
          ? formatMetric('mention_rate', named)
          : `${formatCount(named.numerator ?? 0)} of ${formatCount(named.denominator ?? 0)}`,
      value: named.value,
      range: formatRange('mention_rate', named.range),
    },
    namedShare: named.value === null ? null : formatMetric('mention_rate', named, 0),
    positive: figureOf('sentiment_positive', over.positive, 0),
    phrases: over.phrases,
    wrong: input.facts
      ? wrongFacts(input)
          .slice(0, WRONG_SHOWN)
          .map((story) => wrongLine(story, input))
      : null,
  };
}

/**
 * The wrong facts engines told people who asked about the client, in this period or the one before: one
 * that has gone since is as much news as one that stays (F2-14).
 */
export const wrongFacts = (input: Pick<MonthlyInput, 'checks' | 'before' | 'facts'>): ClaimStory[] =>
  input.facts
    ? claimStories(
        [...input.before, ...input.checks]
          .filter((check) => check.branded)
          .flatMap((check) =>
            check.answers
              .filter((run) => isValid(metricAnswerOf(run)))
              .map((run) => ({
                prompt_id: run.prompt_id,
                engine: run.engine,
                run: run.run,
                claims: run.claims,
                checked_on: check.checked_on,
              })),
          ),
      )
    : [];

const isGone = (story: ClaimStory): boolean => story.runs === 0;
/** Those no engine says any more, for "What changed". */
export const goneFacts = (stories: readonly ClaimStory[]): ClaimStory[] => stories.filter(isGone);

function wrongLine(story: ClaimStory, input: Pick<MonthlyInput, 'checks' | 'before'>): WrongFactLine {
  const key = claimKey(story.fact_field, story.claimed_value);
  const saying = [...input.checks, ...input.before]
    .filter((check) => check.branded && check.checked_on === story.last_seen)
    .flatMap((check) => check.answers)
    .filter(
      (run) =>
        run.engine === story.engine &&
        run.claims.some(
          (claim) =>
            claim.contradicts &&
            claim.fact_field === story.fact_field &&
            claimKey(claim.fact_field, claim.claimed_value) === key,
        ),
    )
    .sort((a, b) => a.run - b.run);
  const gone = isGone(story);
  return {
    field: story.fact_field === 'other' ? 'Fact' : FACT_FIELD_LABELS[story.fact_field],
    claim: story.claimed_value,
    engine: story.engine,
    gone,
    note: gone
      ? `not seen on ${ENGINE_LABELS[story.engine]} since ${shortDay(story.last_seen)}`
      : `${story.runs} of ${story.of} runs on ${ENGINE_LABELS[story.engine]}, last on ${shortDay(story.last_seen)}`,
    answer: saying.find((run) => run.link_id !== null)?.link_id ?? null,
  };
}

// The client's own pages ----------------------------------------------------------------------------

export function citedBlock(input: MonthlyInput, baseline: boolean): CitedBlock {
  const runs = (checks: readonly ReportCheck[]) => countedRuns(checks.filter((check) => !check.branded));
  const now = runs(input.checks);
  const before = runs(input.before);
  const { value, previous } = periodValue(
    'citation_share',
    now.map(metricAnswerOf),
    baseline ? null : before.map(metricAnswerOf),
    input.client.id,
    { rho: input.rho, bootstrap: false },
  );
  const pages = ownCitedPages(now, before, input.pageKey, input.rho);
  return {
    share: compared('citation_share', value, previous),
    pages: pages.slice(0, PAGES_SHOWN).map((page) => ({
      url: page.url,
      label: addressWords(page.url),
      answers: page.answers,
      engines: page.engines.length,
      change: before.length === 0 ? null : page.change,
      verdict: before.length === 0 ? null : page.verdict,
    })),
    more: Math.max(0, pages.length - PAGES_SHOWN),
  };
}

/** The days a period's checks were asked on, oldest first. */
export const checkDays = (checks: readonly Pick<ReportCheck, 'checked_on'>[]): string[] =>
  [...new Set(checks.map((check) => check.checked_on))].sort();
