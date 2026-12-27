import { closingDay, dayOf } from '@cq/billing';
import { atomic, iso, type Db } from './db';
import { audit, giveUpMandate, holdPlan } from './plan';

/**
 * The end of a workspace (step 15 section 4.8; F8-14, SP-33): everything in it is deleted on the day its
 * Owner chose, or 30 days after its plan stopped and never without the last notice. Payments, invoices and
 * the audit log stay: the books have to be kept (S15-47), and the log says what became of the workspace.
 */

interface Due {
  readonly id: string;
  /** Its Owner asked for it. Else its plan stopped, and `told_at` is when the last notice went. */
  readonly asked: boolean;
  readonly closes_at: Date;
  readonly told_at: Date;
}

/** The workspaces whose day has come, or the one named if its day has. */
async function readDue(db: Db, workspaceId: string | null, now: Date): Promise<Due[]> {
  const rows = await db<Due[]>`
    select w.id, w.status = 'deletion_scheduled' as asked, s.closes_at, n.sent_at as told_at
    from public.workspaces w
    left join public.subscriptions s on s.workspace_id = w.id
    left join public.billing_notices n on n.workspace_id = w.id and n.kind = 'closing' and n.state = 'sent'
      and n.about = private.billing_day(s.closes_at)::text
    where (w.deletion_scheduled_for <= ${iso(now)}
        or (w.status = 'active' and s.closes_at <= ${iso(now)} and n.id is not null))
      and ${workspaceId === null ? db`true` : db`w.id = ${workspaceId}`}
    order by w.id`;
  return rows.filter((row) => row.asked || dayOf(now) >= closingDay(dayOf(row.closes_at), row.told_at));
}

export async function workspacesToDelete(db: Db, now: Date): Promise<string[]> {
  return (await readDue(db, null, now)).map((row) => row.id);
}

/**
 * What became of a workspace whose day had come:
 * - `deleted`: it is gone. `slackTokenBox` is its Slack token when no other workspace uses that Slack;
 * - `waits`: a payment, a mandate or an invoice of it is on the way, so the next look tries again;
 * - `kept`: its Owner chose a plan or cancelled the deletion a moment before.
 */
export type Deletion =
  | { readonly outcome: 'deleted'; readonly slackTokenBox: string | null }
  | { readonly outcome: 'waits' | 'kept' };

/** Deletes a workspace with everything in it, all or nothing. */
export async function deleteWorkspace(db: Db, workspaceId: string, now: Date): Promise<Deletion> {
  return atomic(db, async (tx) => {
    // Years of tracking are millions of rows, more than the database's usual limit of time allows.
    await tx`set local statement_timeout = 0`;
    const held = await holdPlan(tx, workspaceId);
    const [due] = held ? await readDue(tx, workspaceId, now) : [];
    if (!due) return { outcome: 'kept' };
    if (await isUnderWay(tx, workspaceId, now)) return { outcome: 'waits' };

    const [slack] = await tx<{ team_id: string; token_box: string }[]>`
      select team_id, token_box from public.slack_connections
      where workspace_id = ${workspaceId} and token_box is not null`;
    await tx`
      insert into private.tasks_to_delete (task_id)
      select distinct l.task_id
      from public.projects p join public.answer_links l on l.project_id = p.id
      where p.workspace_id = ${workspaceId}
      on conflict (task_id) do nothing`;
    await audit(
      tx,
      workspaceId,
      null,
      'workspace.deleted',
      due.asked ? { because: 'asked' } : { because: 'plan_stopped', told_at: iso(due.told_at) },
    );
    await tx`delete from public.workspaces where id = ${workspaceId}`;
    const slackTokenBox = slack && (await leavesLast(tx, slack.team_id)) ? slack.token_box : null;
    return { outcome: 'deleted', slackTokenBox };
  });
}

/**
 * Money that is on its way needs the workspace: a page that can still be paid, a mandate that the provider
 * may still charge, and a payment whose invoice, which names the customer, is not written yet. A mandate that
 * lives is given up here; the job that stops them tells the provider.
 */
async function isUnderWay(tx: Db, workspaceId: string, now: Date): Promise<boolean> {
  const live = await tx`
    select 1 from public.checkouts where workspace_id = ${workspaceId} and mandate_state = 'live'`;
  if (live.length > 0) await giveUpMandate(tx, workspaceId, now);
  const underWay = await tx`
    select 1 from public.checkouts c
    where c.workspace_id = ${workspaceId} and (c.state in ('requested', 'open') or c.mandate_state = 'ending')
    union all
    select 1 from public.payments p
    where p.workspace_id = ${workspaceId} and p.applied
      and not exists (select 1 from public.invoices i where i.payment_id = p.id)`;
  return underWay.length > 0;
}

/** Whoever leaves a Slack last gives its token up, so those who leave or join it wait for each other here. */
async function leavesLast(tx: Db, teamId: string): Promise<boolean> {
  await tx`select pg_advisory_xact_lock(hashtextextended('slack_connections', 0))`;
  const [row] = await tx<{ unused: boolean }[]>`select private.slack_unused(${teamId}) as unused`;
  return row?.unused ?? false;
}

/**
 * Looks at up to `limit` tasks that deleted workspaces had, and deletes those that nobody else has, with
 * their answers; the raw answers are put down for removal. One whose answer is still on its way waits for
 * it. How many were looked at: fewer than `limit` when that was the last of them.
 */
export async function deleteUnusedTasks(db: Db, limit: number): Promise<number> {
  return atomic(db, async (tx) => {
    const taken = await tx<{ id: string }[]>`
      with next as (
        select q.task_id from private.tasks_to_delete q
        left join public.tasks t on t.id = q.task_id
        where t.id is null or t.state not in ('posting', 'posted')
        order by q.task_id
        limit ${limit}
        for update of q skip locked)
      delete from private.tasks_to_delete q using next where q.task_id = next.task_id
      returning q.task_id as id`;
    if (taken.length === 0) return 0;
    const ids = tx.array(taken.map((task) => task.id));
    // Whoever asks the same question holds its task first (`requestRuns`), so nobody joins one that goes.
    await tx`select 1 from public.tasks where id = any(${ids}::uuid[]) order by id for update`;
    await tx`
      with unused as (
        select t.id, t.retry_of, a.id as answer_id, a.raw_object_key
        from public.tasks t
        left join public.answers a on a.task_id = t.id
        where t.id = any(${ids}::uuid[])
          and not exists (select 1 from public.answer_links l where l.task_id = t.id)
          and not exists (select 1 from public.answer_links l where l.answer_id = a.id)
          and not exists (select 1 from public.extractions x where x.answer_id = a.id)
          and not exists (select 1 from public.usage_events u where u.answer_id = a.id)
          and not exists (select 1 from public.tasks r where r.retry_of = t.id)
      ), files as (
        insert into private.files_to_delete (key)
        select u.raw_object_key from unused u where u.raw_object_key is not null
        on conflict (key) do nothing
      ), first_tries as (
        -- The task that this one was the retry of is needed by nobody else now.
        insert into private.tasks_to_delete (task_id)
        select u.retry_of from unused u where u.retry_of is not null
        on conflict (task_id) do nothing
      ), gone as (
        delete from public.answers a using unused u where a.id = u.answer_id
      )
      delete from public.tasks t using unused u where t.id = u.id`;
    return taken.length;
  });
}
