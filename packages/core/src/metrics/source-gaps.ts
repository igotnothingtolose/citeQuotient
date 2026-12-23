import type { PageVerdict } from '../fixes';
import { DAILY_RUNS_PER_CHECK, ENGINES, RUNS_PER_CHECK, type Engine } from '../scope';
import { countedCells, type StoredCell } from './cells';
import { brandInCell, winnerOf } from './gaps';
import { isValid, mergedBasis, metricAnswerOf, namedIn, type MetricAnswer, type StoredRun } from './input';
import {
  BEFORE_AFTER_MIN_AFTER_WEEKS,
  beforeAfter,
  beforeAfterWindows,
  weekKey,
  type BeforeAfter,
  type BeforeAfterWindow,
} from './reports';
import { citedPages, type CitedPage, type Citing } from './sites';
import { designEffectFor, type RhoByEngine } from './tracking';
import { numberValue, stateValue, type MetricValue, type Verdict } from './value';

/*
 * Source gaps and the fix list (step 12; F5): the 30 days they read, a page's priority and which
 * pages the list shows, the coverage of cited pages, the change of the client's own pages, how fresh
 * a page is, and whether the questions a fix targets moved after it. The sites and pages themselves
 * are in `sites.ts`. Callers pass the non-branded answers, with each question under its current
 * version, so an edited question stays one question.
 */

const DAY_MS = 86_400_000;

/** Sources are read over this many days (F5-01) and compared with as many before (F5-03). */
export const SOURCE_DAYS = 30;

/** Days from `from` up to, not including, `to`, both `YYYY-MM-DD` in UTC. */
export interface DayWindow {
  readonly from: string;
  readonly to: string;
}

/** The last 30 days, today included, and the 30 before them. */
export function sourceWindows(now: Date): { readonly current: DayWindow; readonly previous: DayWindow } {
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + DAY_MS;
  const day = (daysBefore: number): string => new Date(end - daysBefore * DAY_MS).toISOString().slice(0, 10);
  return {
    current: { from: day(SOURCE_DAYS), to: day(0) },
    previous: { from: day(2 * SOURCE_DAYS), to: day(SOURCE_DAYS) },
  };
}

// Page priority -----------------------------------------------------------------------------------

/** c(u, p): how many of a page's citing answers were given to each question. */
export function citationsByPrompt(citing: readonly Pick<StoredRun, 'prompt_id'>[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { prompt_id } of citing) counts.set(prompt_id, (counts.get(prompt_id) ?? 0) + 1);
  return counts;
}

/**
 * L(p): the questions a tracked rival wins (F5-06). Winning on one engine in the question's latest
 * check is enough, unless the client shares the win: the cells and winners F4's screen shows.
 */
export function lostPrompts(cells: readonly StoredCell[], clientKey: string): Set<string> {
  const lost = new Set<string>();
  for (const cell of countedCells(cells)) {
    const winners = winnerOf(cell)?.brands ?? [];
    if (winners.some((brand) => brand.role === 'rival') && !winners.some((brand) => brand.key === clientKey))
      lost.add(cell.prompt_id);
  }
  return lost;
}

/** S(u) = Σ over questions p of c(u, p) × (1 + L(p)): pages that feed lost questions rank first (F5-06). */
export function pageScore(citations: ReadonlyMap<string, number>, lost: ReadonlySet<string>): number {
  let score = 0;
  for (const [prompt, count] of citations) score += count * (lost.has(prompt) ? 2 : 1);
  return score;
}

/** With more gaps than this, the strongest are listed and the rest archived (F5-06, F5-14). */
export const GAPS_SHOWN = 20;

/**
 * The gap list: the 20 gaps with the highest scores, and the rest archived. A page that could not be
 * checked is no gap yet, so it never takes a gap's place: it stands where its score puts it, down to
 * the last gap listed, and 20 of those are shown at most.
 */
export function rankGaps<
  T extends { readonly url: string; readonly score: number; readonly answers: number },
>(pages: readonly T[], isGap: (page: T) => boolean): { readonly shown: T[]; readonly archived: T[] } {
  const shown: T[] = [];
  const archived: T[] = [];
  let gaps = 0;
  let others = 0;
  const ranked = [...pages].sort(
    (a, b) => b.score - a.score || b.answers - a.answers || a.url.localeCompare(b.url),
  );
  for (const page of ranked) {
    const gap = isGap(page);
    if (gap) gaps += 1;
    else others += 1;
    (gaps <= GAPS_SHOWN && (gap || others <= GAPS_SHOWN) ? shown : archived).push(page);
  }
  return { shown, archived };
}

// Coverage of cited pages -------------------------------------------------------------------------

const CHECKED: ReadonlySet<PageVerdict> = new Set(['rivals_not_you', 'names_you', 'no_rivals']);

/**
 * Coverage of cited pages (F5-13): of the third-party pages that were checked, the share that names
 * the client. A page that could not be read, or that nobody is sure about, is in neither count.
 */
export function pageCoverage(verdicts: readonly (PageVerdict | null)[]): MetricValue {
  const checked = verdicts.filter((verdict) => verdict !== null && CHECKED.has(verdict));
  if (checked.length === 0) return stateValue('not_checked');
  const naming = checked.filter((verdict) => verdict === 'names_you').length;
  return numberValue({
    value: naming / checked.length,
    numerator: naming,
    denominator: checked.length,
  });
}

// The client's own pages --------------------------------------------------------------------------

/** One of the client's pages that answers cite (F5-03). */
export interface OwnPage extends CitedPage {
  /** The answers that cited it in the 30 days before. */
  readonly previous: number;
  /** Now less then. */
  readonly change: number;
  /**
   * Whether that change is more than normal swing (DR-02). It is the page's share of the answers that
   * is tested, because one window can hold four weekly checks and the other five.
   */
  readonly verdict: Verdict;
}

/** A run with the time its check was scheduled for. */
export type DatedRun = StoredRun & { readonly at: Date };

/**
 * The client's cited pages, the most cited first, with the change on the 30 days before (F5-03) and
 * step 06's test of it: a verdict needs what a before-and-after needs, 100 answers in each window.
 */
export function ownCitedPages<T extends DatedRun>(
  current: readonly T[],
  previous: readonly DatedRun[],
  keyOf?: (url: string) => string,
  rho?: RhoByEngine,
): (OwnPage & Citing<T>)[] {
  const before = new Map(citedPages(previous, keyOf).map((page) => [page.key, page.answers]));
  const counted = (runs: readonly DatedRun[]) => runs.filter((run) => isValid(metricAnswerOf(run)));
  const [now, then] = [counted(current), counted(previous)];
  const deff = designEffectFor([...now, ...then].map(metricAnswerOf), rho);
  const window = (runs: readonly DatedRun[], mentions: number): BeforeAfterWindow => ({
    mentions,
    runs: runs.length,
    weeks: new Set(runs.map(({ at }) => weekKey(at))).size,
  });
  return citedPages(current, keyOf)
    .filter((page) => page.class === 'own')
    .map((page) => {
      const cited = before.get(page.key) ?? 0;
      const { verdict } = beforeAfter(window(then, cited), window(now, page.answers), deff);
      return { ...page, previous: cited, change: page.answers - cited, verdict };
    });
}

// Freshness ---------------------------------------------------------------------------------------

/** A key page nobody has updated for this many months is worth refreshing (F5-08). */
export const STALE_AFTER_MONTHS = 12;

/** `unknown`: the page shows no date, which is never read as old (F5-08, F5-14). */
export type Freshness = 'fresh' | 'stale' | 'unknown';

export function pageFreshness(updated: Date | null, now: Date): Freshness {
  if (updated === null || Number.isNaN(updated.getTime())) return 'unknown';
  const limit = new Date(now);
  limit.setUTCMonth(limit.getUTCMonth() - STALE_AFTER_MONTHS);
  return updated < limit ? 'stale' : 'fresh';
}

// The questions a fix targets ---------------------------------------------------------------------

/** A question a fix should move (F5-09). */
export interface FixTarget {
  readonly prompt_id: string;
  /** The engines it should move on; null for all of them. */
  readonly engines: readonly Engine[] | null;
}

const targetOf = (
  targets: readonly FixTarget[],
): ((asked: { readonly prompt_id: string; readonly engine: Engine }) => boolean) => {
  const engines = new Map(targets.map((target) => [target.prompt_id, target.engines]));
  return ({ prompt_id, engine }) => {
    const wanted = engines.get(prompt_id);
    return wanted !== undefined && (wanted === null || wanted.includes(engine));
  };
};

/**
 * How often the client is named on a fix's questions in their latest check: "named in 14 of 36
 * runs". Branded questions are left out, as everywhere in the headline (F2-04): they name the client
 * themselves.
 */
export function targetPresence(
  cells: readonly StoredCell[],
  targets: readonly FixTarget[],
  clientKey: string,
): MetricValue {
  const targeted = targetOf(targets);
  const wanted = cells.filter(targeted);
  const counted = countedCells(wanted);
  const basis = mergedBasis(counted.map((cell) => cell.basis));
  const runs = counted.reduce((sum, cell) => sum + cell.runs, 0);
  if (counted.length === 0)
    return stateValue(wanted.length > 0 ? 'no_non_branded_prompts' : 'not_checked', basis);
  if (runs === 0) return stateValue(counted[0]?.state ?? 'not_checked', basis);
  const named = counted.reduce((sum, cell) => sum + (brandInCell(cell, clientKey)?.k ?? 0), 0);
  return numberValue({ value: named / runs, numerator: named, denominator: runs }, basis);
}

/**
 * The runs a fix's questions give in 4 weeks, the length of each window: a verdict needs 100
 * (`BEFORE_AFTER_MIN_RUNS`), so a fix with too few questions can be told so while it is written.
 */
export const targetRuns = (
  targets: readonly {
    readonly engines: readonly Engine[] | null;
    readonly schedule: 'weekly' | 'daily';
    readonly branded: boolean;
  }[],
): number =>
  targets
    .filter((target) => !target.branded)
    .reduce(
      (sum, { engines, schedule }) =>
        sum +
        (engines ?? ENGINES).length * (schedule === 'daily' ? 28 * DAILY_RUNS_PER_CHECK : 4 * RUNS_PER_CHECK),
      0,
    );

/** One answer of the weeks around a fix. */
export interface WatchedAnswer {
  /** When its check was scheduled for. */
  readonly at: Date;
  /** The question named the client when the check was opened. */
  readonly branded: boolean;
  /** The version of the question it answers: a new one for each edit. */
  readonly version: string;
  readonly answer: MetricAnswer;
}

/** The before and after of a fix as it is stored and shown (F5-12). */
export interface FixEvidence {
  readonly before: BeforeAfterWindow;
  readonly after: BeforeAfterWindow;
  readonly delta: number | null;
  readonly z: number | null;
  readonly z_eff: number | null;
  readonly deff: number;
  readonly verdict: BeforeAfter['verdict'];
  /** Target questions not compared, because they were edited, paused or added in these weeks. */
  readonly left_out: number;
}

/**
 * Presence on a fix's questions in the 4 weeks before it was marked done against weeks 2 to 5 after,
 * with step 06's test and design effect (F5-11, F5-12). Asked before the last week is in, it reads
 * the weeks there are. Once there are enough of them for a verdict, only the questions asked in the
 * same words before and after are compared: a question that was edited, paused or added in between
 * would move the share by itself.
 */
export function fixEvidence(input: {
  readonly done: Date;
  readonly targets: readonly FixTarget[];
  readonly answers: readonly WatchedAnswer[];
  readonly clientKey: string;
  readonly rho?: RhoByEngine;
}): FixEvidence {
  const windows = beforeAfterWindows(input.done);
  const targeted = targetOf(input.targets);
  const read = input.answers.filter(({ branded, answer }) => !branded && targeted(answer) && isValid(answer));
  const within = ({ from, to }: { readonly from: Date; readonly to: Date }) =>
    read.filter(({ at }) => at >= from && at < to);
  const count = (answers: readonly WatchedAnswer[]): BeforeAfterWindow => ({
    mentions: answers.filter(({ answer }) => namedIn(answer, input.clientKey) !== undefined).length,
    runs: answers.length,
    weeks: new Set(answers.map(({ at }) => weekKey(at))).size,
  });
  let before = within(windows.before);
  let after = within(windows.after);
  let leftOut = 0;
  if (count(after).weeks >= BEFORE_AFTER_MIN_AFTER_WEEKS) {
    const [asked, since] = [versionsOf(before), versionsOf(after)];
    const same = (prompt: string): boolean => {
      const all = new Set([...(asked.get(prompt) ?? []), ...(since.get(prompt) ?? [])]);
      return asked.has(prompt) && since.has(prompt) && all.size === 1;
    };
    leftOut = [...new Set([...asked.keys(), ...since.keys()])].filter((prompt) => !same(prompt)).length;
    before = before.filter(({ answer }) => same(answer.prompt_id));
    after = after.filter(({ answer }) => same(answer.prompt_id));
  }
  const deff = designEffectFor(
    [...before, ...after].map(({ answer }) => answer),
    input.rho,
  );
  const [then, now] = [count(before), count(after)];
  const { delta, test, verdict } = beforeAfter(then, now, deff);
  return {
    before: then,
    after: now,
    delta,
    z: test?.z ?? null,
    z_eff: test?.z_eff ?? null,
    deff,
    verdict,
    left_out: leftOut,
  };
}

function versionsOf(answers: readonly WatchedAnswer[]): Map<string, Set<string>> {
  const versions = new Map<string, Set<string>>();
  for (const { version, answer } of answers) {
    const known = versions.get(answer.prompt_id) ?? new Set<string>();
    versions.set(answer.prompt_id, known.add(version));
  }
  return versions;
}

/** "Won" is suggested for a rise beyond normal swing, never for a fall, and a person confirms it (F5-11). */
export const suggestsWon = (evidence: Pick<FixEvidence, 'delta' | 'verdict'>): boolean =>
  evidence.verdict === 'real_change' && evidence.delta !== null && evidence.delta > 0;

/** The last day (`YYYY-MM-DD`) whose answers count for a fix marked done at this time: the Sunday of week 5. */
export const measuredUntil = (done: Date): string =>
  new Date(beforeAfterWindows(done).after.to.getTime() - DAY_MS).toISOString().slice(0, 10);
