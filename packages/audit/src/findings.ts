import {
  brandMentions,
  cellsOf,
  clientLabel,
  lostQuestion,
  metricAnswerOf,
  questionCounts,
  shareOfVoice,
  winnerOf,
  winsCell,
  type BrandMentions,
  type Cell,
  type LostQuestion,
  type MetricAnswer,
  type QuestionCounts,
  type StoredClaim,
  type StoredRun,
} from '@cq/core';
import type { FixQuestion } from './fixes';

/**
 * What an audit's answers say, before any words: the answers split into those behind the headline
 * numbers and the branded ones kept apart (F1-12), and the counts and winners every block reads.
 * All of it comes from the metric layer (SP-34).
 */

/** One requested answer of an audit: the metric layer's run, with what the report quotes. */
export interface AuditRun extends StoredRun {
  readonly claims: readonly StoredClaim[];
  /** The answer as the engine wrote it, for the exact answers shown. */
  readonly markdown: string | null;
  readonly captured_at: string | null;
}

export interface AuditRival {
  readonly key: string;
  readonly name: string;
  /** Taken from the answers because none were given (F1-17). */
  readonly found: boolean;
}

export interface LostRow extends LostQuestion {
  readonly question: FixQuestion;
}

/** A question on one engine that names the prospect while a rival wins it (F4's Weak label). */
export interface NearWin {
  readonly question: FixQuestion;
  readonly cell: Cell;
  readonly winner: string;
}

export interface Findings {
  /** The answers behind the headline numbers: questions that do not name the prospect. */
  readonly answers: readonly MetricAnswer[];
  readonly branded: readonly MetricAnswer[];
  readonly all: readonly MetricAnswer[];
  readonly cells: readonly Cell[];
  /** Every brand the headline answers name, most mentioned first. */
  readonly mentions: readonly BrandMentions[];
  readonly prospect: QuestionCounts;
  /** The rival recommended in most questions, then with the higher share of voice; null without one. */
  readonly leader: { readonly key: string; readonly name: string; readonly counts: QuestionCounts } | null;
  readonly lost: readonly LostRow[];
  readonly near: readonly NearWin[];
  /** Question and engine pairs the prospect wins. */
  readonly won: readonly { readonly question: FixQuestion; readonly cell: Cell }[];
}

export function auditFindings(
  questions: readonly FixQuestion[],
  runs: readonly AuditRun[],
  prospectKey: string,
): Findings {
  const byId = new Map(questions.map((question) => [question.id, question] as const));
  const all = runs.map(metricAnswerOf);
  const isBranded = (answer: MetricAnswer): boolean => byId.get(answer.prompt_id)?.branded ?? true;
  const answers = all.filter((answer) => !isBranded(answer));
  const cells = cellsOf(answers);
  const mentions = brandMentions(answers);

  const share = (key: string): number => shareOfVoice(answers, key, { bootstrap: false }).value ?? 0;
  const wins = (key: string): number => cells.filter((cell) => winsCell(cell, key)).length;
  const leader =
    mentions
      .filter((brand) => brand.key !== prospectKey)
      .map((brand) => ({ key: brand.key, name: brand.name, counts: questionCounts(cells, brand.key) }))
      .sort(
        (a, b) =>
          b.counts.recommended - a.counts.recommended ||
          share(b.key) - share(a.key) ||
          wins(b.key) - wins(a.key) ||
          a.name.localeCompare(b.name),
      )[0] ?? null;

  const headline = questions.filter((question) => !question.branded);
  const cellsFor = (question: FixQuestion): Cell[] => cells.filter((cell) => cell.prompt_id === question.id);
  const lost = headline.flatMap((question): LostRow[] => {
    const taker = lostQuestion(cellsFor(question), prospectKey);
    return taker ? [{ ...taker, question }] : [];
  });
  // Grouped by the rival that takes them, the one that takes most first, as the report reads them out.
  const taken = new Map<string, number>();
  for (const row of lost) taken.set(row.key, (taken.get(row.key) ?? 0) + 1);
  const grouped = [...lost].sort(
    (a, b) => (taken.get(b.key) ?? 0) - (taken.get(a.key) ?? 0) || a.name.localeCompare(b.name),
  );

  return {
    answers,
    branded: all.filter(isBranded),
    all,
    cells,
    mentions,
    prospect: questionCounts(cells, prospectKey),
    leader,
    lost: grouped,
    near: headline.flatMap((question) =>
      cellsFor(question).flatMap((cell): NearWin[] =>
        clientLabel(cell, prospectKey) === 'weak'
          ? [
              {
                question,
                cell,
                winner: (winnerOf(cell)?.brands ?? []).map((brand) => brand.name).join(' and '),
              },
            ]
          : [],
      ),
    ),
    won: headline.flatMap((question) =>
      cellsFor(question)
        .filter((cell) => winsCell(cell, prospectKey))
        .map((cell) => ({ question, cell })),
    ),
  };
}
