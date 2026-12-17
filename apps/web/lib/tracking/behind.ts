import type { PromptRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { addDays, promptChecksBehind, rollupChecksBehind, windowStart, type CheckOfAnswers } from './answers';
import { addWeeks, weekOf, type AnswersQuery } from './filters';
import { checkedOn, fetchCheck, fetchChecksBetween, fetchWeekChecks } from './reads';

/*
 * The checks behind a number (F2-17), for the answers list and its processed CSV (step 09 sections
 * 4.5 and 4.7): the check a cell names, one prompt's checks of a week, or a week's roll-up, picked
 * by the metric layer's own rules, so both list exactly the answers the number was computed from.
 */

export interface AnswersScope {
  readonly checks: CheckOfAnswers[];
  /** The week the number is about; null before the project's first numbers. */
  readonly week: string | null;
  /** The prompt the number is about, when it is one prompt's. */
  readonly promptId: string | null;
}

export async function answersScope(
  supabase: AppSupabase,
  projectId: string,
  query: AnswersQuery,
  versions: ReadonlyMap<string, PromptRow>,
  weeks: readonly string[],
): Promise<AnswersScope> {
  if (query.check) {
    const check = await fetchCheck(supabase, projectId, query.check);
    if (!check) return { checks: [], week: null, promptId: query.prompt };
    const daily = versions.get(check.prompt_version_id)?.schedule === 'daily';
    const day = checkedOn(check);
    const pool = daily
      ? await fetchChecksBetween(
          supabase,
          projectId,
          windowStart(day),
          addDays(day, 1),
          check.prompt_version_id,
        )
      : [check];
    return {
      checks: promptChecksBehind(pool, daily, { check: check.id }),
      week: weekOf(new Date(check.scheduled_for)),
      promptId: check.prompt_version_id,
    };
  }
  const week = query.week && weeks.includes(query.week) ? query.week : (weeks[0] ?? null);
  if (!week) return { checks: [], week: null, promptId: query.prompt };
  if (query.prompt) {
    const daily = versions.get(query.prompt)?.schedule === 'daily';
    const pool = await fetchChecksBetween(
      supabase,
      projectId,
      daily ? windowStart(week) : week,
      addWeeks(week, 1),
      query.prompt,
    );
    return { checks: promptChecksBehind(pool, daily, { week }), week, promptId: query.prompt };
  }
  return {
    checks: rollupChecksBehind(await fetchWeekChecks(supabase, projectId, week), versions, query),
    week,
    promptId: null,
  };
}
