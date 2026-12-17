import { RUNS_PER_CHECK } from '@cq/core';
import type { EvidenceRecord, RunInput } from '@cq/evidence';
import { formatDate } from '../format';
import type { AppSupabase } from '../supabase/server';
import { addDays, promptChecksBehind, windowStart } from '../tracking/answers';
import { checkedOn, fetchCheck, fetchChecksBetween } from '../tracking/reads';

/*
 * The runs an evidence card's tabs and comparison show (F3-09): the check's 3 runs on the card's
 * engine, or for a prompt checked daily its last 3 days up to this one, each day counting as a run
 * (S06-06), the same answers the metric layer compared. Read with the person's own session (SP-05).
 */

export interface CardRun extends RunInput {
  /** The run is the one the card shows. */
  readonly current: boolean;
}

export async function fetchCardRuns(supabase: AppSupabase, record: EvidenceRecord): Promise<CardRun[]> {
  const { link, prompt } = record;
  // An audit's answer (F1) has no check; its runs are compared on the audit.
  if (link.check_id === null) return [];
  const daily = prompt.schedule === 'daily';
  let checkIds = [link.check_id];
  const days = new Map<string, string>();
  if (daily) {
    const check = await fetchCheck(supabase, link.project_id, link.check_id);
    if (check) {
      const day = checkedOn(check);
      const pool = await fetchChecksBetween(
        supabase,
        link.project_id,
        windowStart(day),
        addDays(day, 1),
        check.prompt_version_id,
      );
      const window = promptChecksBehind(pool, true, { check: check.id });
      // A check still collecting is not in the window yet: it shows alone.
      for (const each of window.length > 0 ? window : [{ id: check.id, checked_on: day }])
        days.set(each.id, each.checked_on);
      checkIds = [...days.keys()];
    }
  }
  const { data, error } = await supabase.rpc('answers_behind', {
    p_project_id: link.project_id,
    p_check_ids: checkIds,
    p_engine: link.engine,
    p_limit: checkIds.length * RUNS_PER_CHECK,
    p_offset: 0,
  });
  if (error) throw new Error(`Could not read the runs: ${error.message}`);
  const order = (row: (typeof data)[number]) => (daily ? (days.get(row.check_id) ?? '') : row.run_index);
  return [...data]
    .sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))
    .map((row, index) => {
      const day = days.get(row.check_id);
      return {
        linkId: row.link_id,
        label: daily ? (day ? formatDate(day) : 'Daily check') : `Run ${row.run_index}`,
        run: daily ? index + 1 : row.run_index,
        status: row.answer_id === null ? null : row.status,
        modelLabel: row.model_label,
        extractionStatus: row.extraction_status,
        brands: row.brands,
        citations: row.citations,
        current: row.link_id === link.id,
      };
    });
}
