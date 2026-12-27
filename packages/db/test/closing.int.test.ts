import { randomUUID } from 'node:crypto';
import { startOfDay, type Day } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  deleteUnusedTasks,
  deleteWorkspace,
  mandateStopped,
  requestRuns,
  workspacesToDelete,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  billWorkspace,
  connectSlack,
  createUser,
  createWorkspace,
  fillEverything,
  fillInvoice,
  fillPipeline,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from './support';

// The end of a workspace (step 15 section 4.8; F8-14, SP-33): when its day has come, what it waits for, what
// goes and what stays. The days are of 2020 and 2021, years before any other in the database, so no other
// workspace is due by these clocks. Every test is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const at = (day: Day, hours = 0) => new Date(startOfDay(day).getTime() + hours * 3_600_000);
/** When the Owner of these tests has their workspace deleted: half past eleven in the morning in India. */
const DAY = at('2020-12-21', 11.5);

async function agency(tx: Tx, name = 'Northlight Digital') {
  const owner = await createUser(tx, 'owner');
  const { id } = await createWorkspace(tx, owner, 'agency', name);
  return { owner, id };
}

/** The Owner asked for it 30 days before `day`. */
const schedule = (tx: Tx, id: string, day = DAY) => tx`
  update public.workspaces
  set status = 'deletion_scheduled', deletion_requested_at = ${new Date(day.getTime() - 30 * 86_400_000)},
      deletion_scheduled_for = ${day}
  where id = ${id}`;

/** How many rows of a workspace each table has, of those that have any. */
async function rowsOf(tx: Tx, workspaceId: string): Promise<Record<string, number>> {
  const tables = await tx<{ name: string }[]>`
    select c.table_name as name
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'workspace_id' and t.table_type = 'BASE TABLE'
    order by c.table_name`;
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const [row] = await tx<{ count: number }[]>`
      select count(*)::int as count from public.${tx(name)} where workspace_id = ${workspaceId}`;
    counts[name] = row!.count;
  }
  return counts;
}

const tablesWith = (counts: Record<string, number>, has: boolean) =>
  Object.keys(counts).filter((name) => counts[name]! > 0 === has);

const files = async (tx: Tx) =>
  (await tx<{ key: string }[]>`select key from private.files_to_delete order by key`).map((row) => row.key);

/** Whether an answer and the task it came from are still there. */
const stands = async (tx: Tx, run: { answerId: string; taskId: string }) => {
  const [row] = await tx`
    select exists (select 1 from public.answers where id = ${run.answerId}) as answer,
           exists (select 1 from public.tasks where id = ${run.taskId}) as task`;
  return row;
};

const lastEntry = async (tx: Tx, workspaceId: string) => {
  const [row] = await tx`
    select action, actor_id, details from public.audit_log
    where workspace_id = ${workspaceId} order by id desc limit 1`;
  return row;
};

describe('a workspace that its Owner deletes (SP-33)', () => {
  it('goes with everything in it on the day they chose, and leaves the books and the log', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      const run = await fillEverything(tx, owner, id);
      // An audit's PDF and a report's, stored as the worker does.
      await tx`update public.audits set pdf_state = 'ready', pdf_key = 'reports/audits/a.pdf', pdf_bytes = 1
               where workspace_id = ${id}`;
      await tx`update public.client_reports set pdf_state = 'ready', pdf_key = 'reports/clients/c.pdf', pdf_bytes = 1
               where workspace_id = ${id}`;
      await tx`update public.checkouts set mandate_state = 'ended' where workspace_id = ${id}`;
      const [place] = await tx<{ place: number }[]>`
        update public.founding_places set taken_at = now(), held_until = null, locked_until = '2028-12-21'
        where workspace_id = ${id} returning place`;
      await schedule(tx, id);
      const before = await rowsOf(tx, id);
      expect(tablesWith(before, false)).toEqual([]);

      expect(await workspacesToDelete(tx, new Date(DAY.getTime() - 1))).toEqual([]);
      expect(await workspacesToDelete(tx, DAY)).toEqual([id]);
      expect(await deleteWorkspace(tx, id, DAY)).toEqual({
        outcome: 'deleted',
        slackTokenBox: 'v1.a-box-for-a-token',
      });

      const after = await rowsOf(tx, id);
      const books = ['credit_notes', 'invoices', 'payments', 'refunds'];
      expect(tablesWith(after, true)).toEqual(['audit_log', ...books].sort());
      for (const table of books) expect(after[table], table).toBe(before[table]);
      expect(await tx`select 1 from public.workspaces where id = ${id}`).toHaveLength(0);
      // Its people keep their accounts, and its founding place is not given to another agency.
      expect(await tx`select 1 from auth.users where id = ${owner.id}`).toHaveLength(1);
      expect(
        await tx`select workspace_id, taken_at is not null as taken from public.founding_places
                 where place = ${place!.place}`,
      ).toMatchObject([{ workspace_id: null, taken: true }]);
      expect(await lastEntry(tx, id)).toEqual({
        action: 'workspace.deleted',
        actor_id: null,
        details: { because: 'asked' },
      });
      expect(await files(tx)).toEqual([
        // The copy of its data that its Owner asked for, too.
        expect.stringMatching(new RegExp(`^exports/${id}/[0-9a-f-]{36}\\.zip$`)),
        'reports/audits/a.pdf',
        'reports/clients/c.pdf',
        `screenshots/${id}/b.png`,
      ]);

      const [raw] = await tx<{ key: string }[]>`
        select raw_object_key as key from public.answers where id = ${run.answerId}`;
      expect(await deleteUnusedTasks(tx, 100)).toBe(1);
      expect(await stands(tx, run)).toEqual({ answer: false, task: false });
      expect(await files(tx)).toContain(raw!.key);
      expect(await deleteUnusedTasks(tx, 100)).toBe(0);
      expect(await workspacesToDelete(tx, DAY)).toEqual([]);
    });
  });

  it('stays when they change their mind before it is done', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      await schedule(tx, id);
      expect(await workspacesToDelete(tx, DAY)).toEqual([id]);
      await asUser(tx, owner, (as) => as`select public.cancel_workspace_deletion(${id})`);
      expect(await deleteWorkspace(tx, id, DAY)).toEqual({ outcome: 'kept' });
      expect(await tx`select 1 from public.workspaces where id = ${id}`).toHaveLength(1);
      expect(await deleteWorkspace(tx, randomUUID(), DAY)).toEqual({ outcome: 'kept' });
    });
  });

  it('waits for what is still on its way: a mandate, a payment page, an invoice', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      await fillEverything(tx, owner, id);
      await billWorkspace(tx, id, { interval: 'year', cancelled: true });
      await schedule(tx, id);
      const mandates = () => tx`
        select id, mandate_state from public.checkouts where workspace_id = ${id} and mandate_id is not null`;

      // A plan that is paid for a year ahead has a mandate that lives: the provider has to be told first.
      expect(await deleteWorkspace(tx, id, DAY)).toEqual({ outcome: 'waits' });
      const [mandate] = await mandates();
      expect(mandate).toMatchObject({ mandate_state: 'ending' });
      expect(await deleteWorkspace(tx, id, DAY)).toEqual({ outcome: 'waits' });
      await mandateStopped(tx, mandate!.id as string);

      const [page] = await tx<{ id: string }[]>`
        insert into public.checkouts (workspace_id, kind, plan_id, interval, founding, currency, requested_at)
        values (${id}, 'renewal', 'starter', 'month', false, 'INR', ${DAY}) returning id`;
      expect(await deleteWorkspace(tx, id, DAY)).toEqual({ outcome: 'waits' });
      await tx`update public.checkouts set state = 'cancelled', settled_at = ${DAY} where id = ${page!.id}`;

      const [payment] = await tx<{ id: string }[]>`
        insert into public.payments (workspace_id, kind, plan_id, interval, founding, description, period_start,
                                     period_end, currency, tax_treatment, net_minor, cgst_minor, sgst_minor,
                                     igst_minor, total_minor, provider, provider_payment_id, method_label, paid_at)
        select workspace_id, kind, plan_id, interval, founding, description, period_start, period_end, currency,
               tax_treatment, net_minor, cgst_minor, sgst_minor, igst_minor, total_minor, provider,
               ${`pay_${randomUUID().slice(0, 12)}`}, method_label, paid_at
        from public.payments where workspace_id = ${id}
        returning id`;
      expect(await deleteWorkspace(tx, id, DAY)).toEqual({ outcome: 'waits' });
      await fillInvoice(tx, payment!.id);
      expect(await deleteWorkspace(tx, id, DAY)).toMatchObject({ outcome: 'deleted' });
      expect(await rowsOf(tx, id)).toMatchObject({ payments: 2, invoices: 2, checkouts: 0 });
    });
  });

  it('gives its Slack token up only when no other workspace uses that Slack', async () => {
    await inTest(async (tx) => {
      const first = await agency(tx);
      const second = await agency(tx, 'Northlight Labs');
      const team = `T0${randomUUID().slice(0, 8).toUpperCase()}`;
      await asUser(tx, first.owner, (as) => connectSlack(as, first.id, team, 'v1.the-box-of-the-first'));
      await asUser(tx, second.owner, (as) => connectSlack(as, second.id, team, 'v1.the-box-of-the-second'));
      await schedule(tx, first.id);
      await schedule(tx, second.id);
      expect(await deleteWorkspace(tx, first.id, DAY)).toEqual({ outcome: 'deleted', slackTokenBox: null });
      expect(await deleteWorkspace(tx, second.id, DAY)).toEqual({
        outcome: 'deleted',
        slackTokenBox: 'v1.the-box-of-the-second',
      });
    });
  });
});

describe('a workspace whose plan stopped (F8-14)', () => {
  /** Its renewal of 21 Dec 2020 was never paid, so it closes on 28 Jan 2021. */
  const paused = async (tx: Tx) => {
    const { owner, id } = await agency(tx);
    await billWorkspace(tx, id, { status: 'paused', from: '2020-12-21' });
    return { owner, id };
  };
  const tell = (tx: Tx, id: string, about: Day, sent: Date | null) => tx`
    insert into public.billing_notices (workspace_id, kind, about, due_at, state, sent_at, failure)
    values (${id}, 'closing', ${about}, ${sent ?? DAY}, ${sent ? 'sent' : 'failed'}, ${sent},
            ${sent ? null : 'It came back.'})
    on conflict (workspace_id, kind, about) do update
    set state = excluded.state, sent_at = excluded.sent_at, failure = excluded.failure`;

  it('is deleted after 30 days, and never without the last notice a week before', async () => {
    await inTest(async (tx) => {
      const { id } = await paused(tx);
      const late = at('2021-06-01');
      expect(await workspacesToDelete(tx, late)).toEqual([]);
      // One about another day, or one that came back, does not count.
      await tell(tx, id, '2020-12-20', at('2020-12-13', 9));
      await tell(tx, id, '2021-01-28', null);
      expect(await workspacesToDelete(tx, late)).toEqual([]);

      await tell(tx, id, '2021-01-28', at('2021-01-21', 9));
      expect(await workspacesToDelete(tx, new Date(at('2021-01-28').getTime() - 1))).toEqual([]);
      expect(await workspacesToDelete(tx, at('2021-01-28'))).toEqual([id]);

      // The first one came back, and the next reached the Owner on 11 Feb: that one named the 18th.
      await tell(tx, id, '2021-01-28', at('2021-02-11', 9));
      expect(await workspacesToDelete(tx, at('2021-02-17', 23))).toEqual([]);
      expect(await workspacesToDelete(tx, at('2021-02-18'))).toEqual([id]);

      expect(await deleteWorkspace(tx, id, at('2021-02-18'))).toEqual({
        outcome: 'deleted',
        slackTokenBox: null,
      });
      expect(await lastEntry(tx, id)).toMatchObject({
        action: 'workspace.deleted',
        details: { because: 'plan_stopped', told_at: at('2021-02-11', 9).toISOString() },
      });
    });
  });

  it('stays when a plan was chosen, and while its Owner’s own day is still ahead', async () => {
    await inTest(async (tx) => {
      const { id } = await paused(tx);
      await tell(tx, id, '2021-01-28', at('2021-01-21', 9));
      await schedule(tx, id, at('2021-02-20'));
      expect(await workspacesToDelete(tx, at('2021-02-19'))).toEqual([]);
      expect(await workspacesToDelete(tx, at('2021-02-20'))).toEqual([id]);

      const other = await paused(tx);
      await tell(tx, other.id, '2021-01-28', at('2021-01-21', 9));
      await billWorkspace(tx, other.id, { from: '2021-01-27' });
      expect(await workspacesToDelete(tx, at('2021-01-28'))).toEqual([]);
      expect(await deleteWorkspace(tx, other.id, at('2021-01-28'))).toEqual({ outcome: 'kept' });
    });
  });

  it('is kept for 30 days again when its Owner cancels a deletion', async () => {
    await inTest(async (tx) => {
      const closes = async (id: string) => {
        const [row] = await tx<{ closes_at: Date | null; days: number | null }[]>`
          select closes_at, private.billing_day(closes_at) - private.billing_day(now()) as days
          from public.subscriptions where workspace_id = ${id}`;
        return row!;
      };
      const cancel = async ({ owner, id }: { owner: { id: string; email: string }; id: string }) => {
        await schedule(tx, id);
        await asUser(tx, owner, (as) => as`select public.cancel_workspace_deletion(${id})`);
      };
      const stopped = await paused(tx);
      await cancel(stopped);
      expect(await closes(stopped.id)).toMatchObject({ days: 30 });
      // It is a midnight in India, as every day an account closes on.
      const { closes_at } = await closes(stopped.id);
      expect(closes_at!.toISOString()).toMatch(/T18:30:00\.000Z$/);

      const running = await agency(tx);
      await billWorkspace(tx, running.id);
      await cancel(running);
      expect(await closes(running.id)).toEqual({ closes_at: null, days: null });
    });
  });
});

describe('the answers of a workspace that is gone (SP-16)', () => {
  /** A second workspace whose prompt asked the same question in the same hour, so it has the same answer. */
  async function shares(tx: Tx, run: { answerId: string; taskId: string }) {
    const { owner, id } = await agency(tx, 'Kettle & Key');
    const { projectId, promptId } = await fillWorkspace(tx, owner, id);
    const [check] = await tx<{ id: string }[]>`
      insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
      values (${id}, ${projectId}, ${promptId}, date_trunc('hour', now()), 12) returning id`;
    await tx`
      insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                       cache_key, task_id, answer_id, answered_at)
      select ${id}, ${projectId}, ${promptId}, ${check!.id}, engine, run_index, cache_key, ${run.taskId}, id, now()
      from public.answers where id = ${run.answerId}`;
    return id;
  }

  it('stay while another workspace has them, and go with the last', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      const rows = await fillWorkspace(tx, owner, id);
      const shared = await fillPipeline(tx, id, rows);
      const other = await shares(tx, shared);
      await schedule(tx, id);
      await deleteWorkspace(tx, id, DAY);
      expect(await deleteUnusedTasks(tx, 100)).toBe(1);
      expect(await stands(tx, shared)).toEqual({ answer: true, task: true });
      expect(await files(tx)).toEqual([]);

      await schedule(tx, other);
      await deleteWorkspace(tx, other, DAY);
      expect(await deleteUnusedTasks(tx, 100)).toBe(1);
      expect(await stands(tx, shared)).toEqual({ answer: false, task: false });
      expect(await files(tx)).toHaveLength(1);
    });
  });

  it('are looked at in turn, each with the first try that it was the retry of', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      const rows = await fillWorkspace(tx, owner, id);
      const run = await fillPipeline(tx, id, rows);
      const cache = 'a'.repeat(64);
      const [first] = await tx<{ id: string }[]>`
        insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                  language_code, device, state)
        values (${`${cache}.r1.a1.${id}`}, 'chatgpt', 'standard', 1, ${cache}, 'best crm', 2356, 'en', 'desktop',
                'failed')
        returning id`;
      await tx`update public.tasks set attempt = 2, retry_of = ${first!.id} where id = ${run.taskId}`;
      await schedule(tx, id);
      await deleteWorkspace(tx, id, DAY);
      const left = async () => {
        const waiting = await tx<{ id: string }[]>`select task_id as id from private.tasks_to_delete`;
        return waiting.map((task) => task.id);
      };
      expect(await left()).toEqual([run.taskId]);
      expect(await deleteUnusedTasks(tx, 1)).toBe(1);
      expect(await left()).toEqual([first!.id]);
      expect(await deleteUnusedTasks(tx, 1)).toBe(1);
      expect(await tx`select 1 from public.tasks where id in (${run.taskId}, ${first!.id})`).toHaveLength(0);
      expect(await left()).toEqual([]);
    });
  });

  it('that are still on their way are waited for, so nothing arrives for nobody', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      const { projectId, promptId } = await fillWorkspace(tx, owner, id);
      const [check] = await tx<{ id: string }[]>`
        insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
        values (${id}, ${projectId}, ${promptId}, ${DAY}, 2) returning id`;
      const request = {
        engine: 'chatgpt',
        prompt_text: `best crm for ${id}`,
        location_code: 2356,
        language_code: 'en',
        device: 'desktop',
      } as const;
      const run = { workspaceId: id, projectId, promptVersionId: promptId, checkId: check!.id };
      const [posted, waiting] = await requestRuns(
        tx,
        [1, 2].map((runIndex) => ({ ...run, runIndex, queue: 'standard', request, at: DAY })),
        DAY,
      );
      await tx`update public.tasks set state = 'posted', posted_at = ${DAY} where id = ${posted!.taskId}`;
      await schedule(tx, id);
      await deleteWorkspace(tx, id, DAY);

      // The one that was never posted is not posted for nobody.
      expect(await deleteUnusedTasks(tx, 100)).toBe(1);
      const still = await tx<{ id: string }[]>`
        select id from public.tasks where id in (${posted!.taskId}, ${waiting!.taskId})`;
      expect(still.map((task) => task.id)).toEqual([posted!.taskId]);
      await tx`update public.tasks set state = 'failed' where id = ${posted!.taskId}`;
      expect(await deleteUnusedTasks(tx, 100)).toBe(1);
      expect(await tx`select 1 from public.tasks where id = ${posted!.taskId}`).toHaveLength(0);
    });
  });
});
