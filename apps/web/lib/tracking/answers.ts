import {
  DAILY_WINDOW_CHECKS,
  ENGINE_LABELS,
  METRIC_STATE_LABELS,
  latestCheck,
  promptRowChecks,
  rollupChecks,
  type AnswerStatus,
  type StoredBrand,
} from '@cq/core';
import type { CheckRow, PromptRow } from '../supabase/database';
import { ANSWER_FLAG_LABELS, addWeeks, type AnswersQuery } from './filters';

/*
 * Which answers a number counts (F2-17): the screen picks the same checks the metric layer read,
 * with the metric layer's own rules (`rollupChecks`, `promptRowChecks`, `latestCheck`), so the list
 * behind a number is the list the number was computed from. Answers are then listed by the
 * `answers_behind` database function with the person's own session (SP-05).
 */

export interface CheckOfAnswers extends CheckRow {
  /** The metric layer's names for the same facts. */
  readonly prompt_id: string;
  readonly checked_on: string;
}

export const checkOfAnswers = (check: CheckRow): CheckOfAnswers => ({
  ...check,
  prompt_id: check.prompt_version_id,
  checked_on: new Date(check.scheduled_for).toISOString().slice(0, 10),
});

export const addDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The days to read checks from so a daily prompt's window is complete: 2 days before a week or a day. */
export const windowStart = (day: string): string => addDays(day, -(DAILY_WINDOW_CHECKS - 1));

type Versions = ReadonlyMap<string, Pick<PromptRow, 'intent' | 'language' | 'schedule'>>;

/**
 * The checks behind a week's roll-up (the tiles, the trend's point, a split, the brand table and the
 * branded panel): the week's checks of headline or branded prompts, of one intent or language when
 * the number has one, with each daily prompt's last 3 checks of the week (S06-06).
 */
export function rollupChecksBehind(
  checks: readonly CheckRow[],
  versions: Versions,
  query: Pick<AnswersQuery, 'branded' | 'intent' | 'language'>,
): CheckOfAnswers[] {
  const kept = checks.filter((check) => {
    const version = versions.get(check.prompt_version_id);
    return (
      check.is_branded === query.branded &&
      (query.intent === null || version?.intent === query.intent) &&
      (query.language === null || version?.language === query.language)
    );
  });
  return rollupChecks(kept.map(checkOfAnswers), (id) => versions.get(id)?.schedule === 'daily');
}

/**
 * The checks behind one prompt's number: its latest check of the week (or the check a cell names),
 * and for a daily prompt the two days before it. `pool` is the prompt's checks from two days before
 * the week (or the check) onwards.
 */
export function promptChecksBehind(
  pool: readonly CheckRow[],
  daily: boolean,
  end: { readonly week: string } | { readonly check: string },
): CheckOfAnswers[] {
  const all = pool.map(checkOfAnswers);
  const last =
    'check' in end
      ? all.find((check) => check.id === end.check)
      : latestCheck(
          all.filter((check) => check.checked_on >= end.week && check.checked_on < addWeeks(end.week, 1)),
        );
  return last ? promptRowChecks(all, last, daily) : [];
}

export const ANSWER_STATUS_WORDS: Readonly<Record<AnswerStatus, string | null>> = {
  ok: null,
  no_answer: METRIC_STATE_LABELS.no_answer,
  no_ai_overview: METRIC_STATE_LABELS.no_ai_overview,
  error: 'The engine returned an error',
};

/** The brands an answer names, in order, as words: "1. PipeLoop · 2. Corvana". */
export function brandsWords(brands: readonly StoredBrand[] | null): string | null {
  if (!brands || brands.length === 0) return null;
  return [...brands]
    .sort((a, b) => a.position - b.position)
    .map((brand) => `${brand.position}. ${brand.name}`)
    .join(' · ');
}

/** What the list shows, in words: "Answers counted in the week of 30 Nov 2026 on Gemini". */
export function answersTitle(
  query: AnswersQuery,
  names: { brand?: string; prompt?: string; cited?: string },
): string {
  const parts = [
    query.branded ? 'Branded answers' : 'Answers',
    names.cited ? `citing ${names.cited}` : null,
    query.flag ? `flagged “${ANSWER_FLAG_LABELS[query.flag]}”` : null,
    query.brand && names.brand ? `naming ${names.brand}` : null,
    query.phrase ? `that call it “${query.phrase}”` : null,
    query.run ? `from run ${query.run}` : null,
    query.engine ? `on ${ENGINE_LABELS[query.engine]}` : null,
    names.prompt ? `to “${names.prompt}”` : null,
  ];
  return parts.filter(Boolean).join(' ');
}

/** Answers per page. */
export const ANSWERS_PAGE = 25;

/** A short, plain-text start of an answer for the list; the full text opens below it. */
export function excerpt(markdown: string | null, length = 280): string {
  if (!markdown) return '';
  const plain = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > length ? `${plain.slice(0, length - 1).trimEnd()}…` : plain;
}
