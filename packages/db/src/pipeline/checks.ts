import { HOUR_MS, atomic, iso, type Db } from './db';

/** A check still missing runs this long after posting closes as partial (section 4.9, F2-20). */
export const CHECK_DEADLINE_HOURS = 24;

export interface CheckInput {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly promptVersionId: string;
  readonly scheduledFor: Date;
  /** Every run on every engine: 4 engines x 3 runs is 12. */
  readonly runsExpected: number;
}

/** Opens a check (F2-08); asking again for the same prompt version and time gives the same check. */
export async function openCheck(db: Db, input: CheckInput): Promise<string> {
  const [row] = await db<{ id: string }[]>`
    insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
    values (${input.workspaceId}, ${input.projectId}, ${input.promptVersionId}, ${iso(input.scheduledFor)},
            ${input.runsExpected})
    on conflict (prompt_version_id, scheduled_for) do update set runs_expected = public.checks.runs_expected
    returning id`;
  if (!row) throw new Error('the check was not opened');
  return row.id;
}

/**
 * Counts each open check's returned runs: a run has returned when its link holds an answer (any
 * status, "no answer" included) or its task ended without one. A check whose every run has
 * returned is complete (section 4.9). Closed checks are left as they are.
 */
export async function refreshChecks(db: Db, checkIds: readonly string[], now: Date): Promise<void> {
  const ids = [...new Set(checkIds)];
  if (ids.length === 0) return;
  await db`
    with counts as (
      select l.check_id, count(*) filter (where l.answer_id is not null or t.state = 'failed')::int as returned
      from public.answer_links l
      join public.tasks t on t.id = l.task_id
      where l.check_id = any(${db.array(ids)}::uuid[])
      group by l.check_id
    )
    update public.checks c
    set runs_returned = least(c.runs_expected, counts.returned),
        status = case when counts.returned >= c.runs_expected then 'complete'::public.check_status else c.status end,
        closed_at = case when counts.returned >= c.runs_expected then ${iso(now)}::timestamptz else c.closed_at end
    from counts
    where c.id = counts.check_id and c.status = 'open'`;
}

export interface ClosedCheck {
  readonly id: string;
  readonly runs_returned: number;
  readonly runs_expected: number;
}

/**
 * Closes as partial every check still open 24 hours after posting, with its run count (F2-20,
 * F7-09): no change verdict or alert comes from it. An answer that arrives later is still stored
 * and linked, but the check stays closed.
 */
export async function closeStaleChecks(db: Db, now: Date): Promise<ClosedCheck[]> {
  const deadline = new Date(now.getTime() - CHECK_DEADLINE_HOURS * HOUR_MS);
  return atomic(db, async (tx): Promise<ClosedCheck[]> => {
    const stale = await tx<{ id: string }[]>`
      select id from public.checks
      where status = 'open' and posted_at < ${iso(deadline)}
      order by posted_at
      limit 1000
      for update skip locked`;
    const ids = stale.map((row) => row.id);
    if (ids.length === 0) return [];
    await refreshChecks(tx, ids, now);
    const closed = await tx<ClosedCheck[]>`
      update public.checks set status = 'partial', closed_at = ${iso(now)}
      where id = any(${tx.array(ids)}::uuid[]) and status = 'open'
      returning id, runs_returned, runs_expected`;
    return [...closed];
  });
}
