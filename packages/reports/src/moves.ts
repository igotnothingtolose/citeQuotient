import {
  countedCells,
  metricAnswerOf,
  isValid,
  movedCells,
  namedIn,
  storedCellOf,
  type MetricRow,
  type ReportPeriod,
  type StoredCell,
} from '@cq/core';
import type { ReportCheck, ReportQuestion, ReportRun } from './input';
import type { MovedQuestion, Moves } from './report';

const cellsWithin = (rows: readonly MetricRow[], period: Pick<ReportPeriod, 'from' | 'to'>): StoredCell[] =>
  countedCells(
    rows
      .map(storedCellOf)
      .filter(
        (cell): cell is StoredCell =>
          cell !== null && cell.checked_on >= period.from && cell.checked_on < period.to,
      ),
  );

/** The questions a period's stored cells count: the ones that do not name the client. */
export const countedQuestions = (
  rows: readonly MetricRow[],
  period: Pick<ReportPeriod, 'from' | 'to'>,
): string[] => [...new Set(cellsWithin(rows, period).map((cell) => cell.prompt_id))];

/**
 * What the client won and lost between two periods (F6-13, S13-04), each with an answer that shows it:
 * the run that names the client best placed for a win, one that does not name it for a loss.
 */
export function reportMoves(input: {
  readonly rows: readonly MetricRow[];
  readonly period: Pick<ReportPeriod, 'from' | 'to'>;
  readonly previous: Pick<ReportPeriod, 'from' | 'to'>;
  readonly clientId: string;
  readonly questions: readonly ReportQuestion[];
  readonly checks?: readonly ReportCheck[];
}): Moves {
  const { rows, clientId } = input;
  const before = cellsWithin(rows, input.previous);
  const now = cellsWithin(rows, input.period);
  const settled = new Set(
    before.filter((cell) => !cell.state).map((cell) => `${cell.prompt_id} ${cell.engine}`),
  );
  const { won, lost, unsettled } = movedCells(before, now, clientId);
  const answers = new Map((input.checks ?? []).map((check) => [check.id, check.answers]));

  const shown = (cells: readonly StoredCell[], naming: boolean): MovedQuestion[] =>
    input.questions.flatMap((question) => {
      const own = cells.filter((cell) => cell.prompt_id === question.id);
      if (own.length === 0) return [];
      return [
        {
          text: question.text,
          language: question.language,
          engines: own.map((cell) => ({
            engine: cell.engine,
            answer: showing(answers.get(cell.check_id) ?? [], cell, clientId, naming),
          })),
        },
      ];
    });
  return {
    compared: now.filter((cell) => !cell.state && settled.has(`${cell.prompt_id} ${cell.engine}`)).length,
    won: won.length,
    lost: lost.length,
    unsettled,
    wins: shown(won, true),
    losses: shown(lost, false),
  };
}

function showing(
  runs: readonly ReportRun[],
  cell: Pick<StoredCell, 'engine'>,
  clientId: string,
  naming: boolean,
): string | null {
  const read = runs
    .filter((run) => run.engine === cell.engine && run.link_id !== null)
    .map((run) => ({ run, answer: metricAnswerOf(run) }))
    .filter(({ answer }) => isValid(answer))
    .map(({ run, answer }) => ({ run, place: namedIn(answer, clientId)?.position }))
    .filter(({ place }) => (place !== undefined) === naming)
    .sort((a, b) => (a.place ?? 0) - (b.place ?? 0) || a.run.run - b.run.run);
  return read[0]?.run.link_id ?? null;
}
