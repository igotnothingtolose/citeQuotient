import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  fillSources,
  fillWorkspace,
  inRolledBackTransaction,
  refusal,
  type TestUser,
  type Tx,
} from './support';

// Step 12's fix list and page marks (sections 4.2, 4.5 and 4.7; F5-05, F5-09 to F5-12): adding a fix
// with its target questions, the rules of "Done" and "Won", a person's "names us", and how often the
// worker may be asked. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DENIED = /permission denied/;

/** A workspace with one project, its cited page and a fix of its own (`fillSources`). */
async function customer(tx: Tx, name: string) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', `${name} agency`);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { user, ws, rows, ...(await fillSources(tx, ws.id, rows)) };
}
type Customer = Awaited<ReturnType<typeof customer>>;

const as = <T>(tx: Tx, c: Customer | TestUser, work: (as: Tx) => Promise<T>): Promise<T> =>
  asUser(tx, 'user' in c ? c.user : c, work);

interface NewFix {
  readonly type?: string;
  readonly title?: string;
  readonly targets?: unknown;
  readonly pageId?: string | null;
  readonly pageUrl?: string | null;
  readonly ownerRole?: string | null;
  readonly ownerId?: string | null;
  readonly dueOn?: string | null;
}

const createFix = async (tx: Tx, c: Customer, fix: NewFix = {}): Promise<string> => {
  const [row] = await as(
    tx,
    c,
    (me) => me<{ id: string }[]>`
      select public.create_fix(
        p_project_id => ${c.rows.projectId},
        p_type => ${fix.type ?? 'get_listed'},
        p_title => ${fix.title ?? 'Get listed on “Top 10 CRM tools”'},
        p_targets => ${me.json((fix.targets ?? []) as Parameters<Tx['json']>[0])},
        p_page_id => ${fix.pageId ?? null},
        p_page_url => ${fix.pageUrl ?? null},
        p_owner_role => ${fix.ownerRole ?? null},
        p_owner_id => ${fix.ownerId ?? null},
        p_due_on => ${fix.dueOn ?? null}
      ) as id`,
  );
  return row!.id;
};

const setStatus = (tx: Tx, c: Customer, fixId: string, status: string, note: string | null = null) =>
  as(tx, c, (me) => me`select public.set_fix_status(${fixId}, ${status}, ${note})`);

const fixOf = async (tx: Tx, fixId: string): Promise<Record<string, unknown>> => {
  const [row] = await tx`select * from public.fixes where id = ${fixId}`;
  return row as Record<string, unknown>;
};

const openRequests = (tx: Tx, c: Customer) =>
  tx<{ kind: string; page_id: string | null; fix_id: string | null; fresh: boolean; mine: boolean }[]>`
    select kind, page_id, fix_id, fresh, requested_by = ${c.user.id} as mine from public.source_requests
    where project_id = ${c.rows.projectId} and state in ('pending', 'running') order by kind`;

/** What the worker writes once the evidence is in: a rise beyond normal swing, or not. */
const saveEvidence = (tx: Tx, fixId: string, supported: boolean, weeks = 4) => tx`
  update public.fixes set evidence = ${tx.json({ after: { mentions: 49, runs: 288, weeks } })}, evidence_at = now(),
         won_supported = ${supported}
  where id = ${fixId}`;

describe('adding a fix (F5-09, F5-10)', () => {
  it('takes a cited page’s address, its questions and an owner, and asks for the brief', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const fixId = await createFix(tx, alice, {
        title: '  Get listed on   “Top 10 CRM tools” ',
        pageId: alice.pageId,
        // The page's own address wins over whatever is typed beside it.
        pageUrl: 'https://elsewhere.example/',
        targets: [{ prompt_id: alice.rows.promptId, engines: ['chatgpt'] }],
        ownerRole: ' Agency content lead ',
        ownerId: alice.user.id,
        dueOn: '2027-01-06',
      });
      expect(await fixOf(tx, fixId)).toMatchObject({
        type: 'get_listed',
        title: 'Get listed on “Top 10 CRM tools”',
        page_url: 'https://bestcrmguide.in/top-10',
        source_page_id: alice.pageId,
        status: 'todo',
        priority: 'normal',
        owner_role: 'Agency content lead',
        owner_id: alice.user.id,
        created_by: alice.user.id,
        brief: null,
      });
      expect(
        await tx`select prompt_id, engines::text[] as engines from public.fix_targets where fix_id = ${fixId}`,
      ).toEqual([{ prompt_id: alice.rows.promptId, engines: ['chatgpt'] }]);
      expect(await openRequests(tx, alice)).toEqual([
        { kind: 'brief', page_id: null, fix_id: fixId, fresh: false, mine: true },
      ]);
      const [entry] = await tx`
        select action, details from public.audit_log
        where workspace_id = ${alice.ws.id} and entity = 'fix' order by id desc limit 1`;
      expect(entry).toEqual({
        action: 'fix.created',
        details: { title: 'Get listed on “Top 10 CRM tools”', type: 'get_listed' },
      });
      // One fix at a time for a page.
      expect((await refusal(createFix(tx, alice, { pageId: alice.pageId }))).hint).toBe('fix_exists');
    });
  });

  it('keeps “every engine” as every engine, and an edited question as the same target', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const everywhere = await createFix(tx, alice, {
        targets: [
          { prompt_id: alice.rows.promptId, engines: ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'] },
        ],
      });
      expect(await tx`select engines from public.fix_targets where fix_id = ${everywhere}`).toEqual([
        { engines: null },
      ]);
      await as(
        tx,
        alice,
        (me) =>
          me`select public.edit_prompt_text(${alice.rows.promptId}, 'best crm for a small business', false)`,
      );
      const [current] = await tx<{ id: string }[]>`
        select id from public.prompts where supersedes_id = ${alice.rows.promptId}`;
      expect(await tx`select prompt_id from public.fix_targets where fix_id = ${everywhere}`).toEqual([
        { prompt_id: current!.id },
      ]);
    });
  });

  it('refuses what it cannot keep, and says which part', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const bob = await customer(tx, 'bob');
      const hint = async (fix: NewFix) => (await refusal(createFix(tx, alice, fix))).hint;
      expect(await hint({ type: 'write_article' })).toBe('fix_type');
      expect(await hint({ title: '   ' })).toBe('fix_title');
      expect(await hint({ pageUrl: 'corvana.com/compare' })).toBe('fix_page');
      // Another workspace's page, question or member is not this project's.
      expect(await hint({ pageId: bob.pageId })).toBe('fix_page');
      expect(await hint({ targets: [{ prompt_id: bob.rows.promptId }] })).toBe('fix_targets');
      expect(await hint({ ownerId: bob.user.id })).toBe('fix_owner');
      expect(await hint({ targets: { prompt_id: alice.rows.promptId } })).toBe('fix_targets');
      expect(await hint({ targets: [{ prompt_id: alice.rows.promptId, engines: ['perplexity'] }] })).toBe(
        'fix_targets',
      );
      const twice = [{ prompt_id: alice.rows.promptId }, { prompt_id: alice.rows.promptId }];
      expect(await hint({ targets: twice })).toBe('fix_targets');
      expect(await tx`select id from public.fixes where project_id = ${alice.rows.projectId}`).toHaveLength(
        1,
      );

      await tx`update public.projects set status = 'archived' where id = ${alice.rows.projectId}`;
      expect(await hint({})).toBe('project_closed');
    });
  });

  it('changes what a fix says, but not its questions once it is done', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const fixId = await createFix(tx, alice, {
        type: 'add_schema',
        pageUrl: 'https://corvana.com/pricing',
      });
      const update = (targets: unknown, title = 'Add FAQ schema to the pricing page') =>
        as(
          tx,
          alice,
          (me) =>
            me`select public.update_fix(${fixId}, ${title}, 'https://corvana.com/pricing#faq', '2026-11-10',
                                        'Developer has the brief',
                                        ${targets === null ? null : me.json(targets as Parameters<Tx['json']>[0])})`,
        );
      await update([{ prompt_id: alice.rows.promptId }]);
      expect(await fixOf(tx, fixId)).toMatchObject({
        title: 'Add FAQ schema to the pricing page',
        page_url: 'https://corvana.com/pricing#faq',
        notes: 'Developer has the brief',
      });
      expect(await tx`select 1 from public.fix_targets where fix_id = ${fixId}`).toHaveLength(1);
      await setStatus(tx, alice, fixId, 'done');
      expect((await refusal(update([]))).hint).toBe('fix_targets_settled');
      await update(null, 'Add FAQ schema');
      expect(await fixOf(tx, fixId)).toMatchObject({ title: 'Add FAQ schema' });
      expect(await tx`select 1 from public.fix_targets where fix_id = ${fixId}`).toHaveLength(1);
    });
  });

  it('lets a member pick the owner in the list, and nothing else, straight in the table', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const bob = await customer(tx, 'bob');
      const dana = await createUser(tx, 'dana');
      await tx`insert into public.members (workspace_id, user_id, role) values (${alice.ws.id}, ${dana.id}, 'member')`;
      await as(
        tx,
        dana,
        (me) => me`update public.fixes set owner_role = 'Client marketing', owner_id = ${dana.id}
                   where id = ${alice.fixId}`,
      );
      expect(await fixOf(tx, alice.fixId)).toMatchObject({
        owner_role: 'Client marketing',
        owner_id: dana.id,
      });
      await expect(
        as(
          tx,
          alice,
          (me) => me`update public.fixes set owner_id = ${bob.user.id} where id = ${alice.fixId}`,
        ),
      ).rejects.toThrow(/fixes_owner_fk/);
      await expect(
        as(tx, alice, (me) => me`update public.fixes set status = 'won' where id = ${alice.fixId}`),
      ).rejects.toThrow(DENIED);
      // A member who leaves takes the link along and leaves the role.
      await tx`delete from public.members where workspace_id = ${alice.ws.id} and user_id = ${dana.id}`;
      expect(await fixOf(tx, alice.fixId)).toMatchObject({ owner_role: 'Client marketing', owner_id: null });
    });
  });
});

describe('“Done” and “Won” (F5-11)', () => {
  it('watches a fix from the day it is done, and starts again when it is taken back', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      await setStatus(tx, alice, alice.fixId, 'in_progress');
      expect(await fixOf(tx, alice.fixId)).toMatchObject({ status: 'in_progress', done_at: null });
      await setStatus(tx, alice, alice.fixId, 'done');
      expect((await fixOf(tx, alice.fixId)).done_at).not.toBeNull();
      await saveEvidence(tx, alice.fixId, true);
      await setStatus(tx, alice, alice.fixId, 'todo');
      expect(await fixOf(tx, alice.fixId)).toMatchObject({
        status: 'todo',
        done_at: null,
        evidence: null,
        won_supported: false,
      });
    });
  });

  it('needs the evidence or a note for “Won”, and records who said so', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      await setStatus(tx, alice, alice.fixId, 'done');
      expect((await refusal(setStatus(tx, alice, alice.fixId, 'won'))).hint).toBe('note_needed');
      expect((await refusal(setStatus(tx, alice, alice.fixId, 'won', '  '))).hint).toBe('note_needed');
      await saveEvidence(tx, alice.fixId, false);
      expect((await refusal(setStatus(tx, alice, alice.fixId, 'won'))).hint).toBe('note_needed');

      // Client and agency disagree with the numbers: a person's note overrides (F5-14).
      await setStatus(tx, alice, alice.fixId, 'won', 'Client confirmed the listing went live');
      expect(await fixOf(tx, alice.fixId)).toMatchObject({
        status: 'won',
        won_by: alice.user.id,
        won_note: 'Client confirmed the listing went live',
        won_supported: false,
      });
      // Back to done, it was done when it was done and its evidence stays.
      await setStatus(tx, alice, alice.fixId, 'done');
      expect(await fixOf(tx, alice.fixId)).toMatchObject({
        status: 'done',
        won_at: null,
        won_note: null,
        evidence: { after: { mentions: 49, runs: 288, weeks: 4 } },
      });

      await saveEvidence(tx, alice.fixId, true);
      await setStatus(tx, alice, alice.fixId, 'won');
      expect(await fixOf(tx, alice.fixId)).toMatchObject({
        status: 'won',
        won_note: null,
        won_supported: true,
      });
      const log = await tx<{ details: Record<string, unknown> }[]>`
        select details from public.audit_log
        where workspace_id = ${alice.ws.id} and action = 'fix.status_changed' order by id`;
      expect(log.map(({ details }) => [details.from, details.to, details.evidence, details.note])).toEqual([
        ['todo', 'done', undefined, undefined],
        ['done', 'won', false, 'Client confirmed the listing went live'],
        ['won', 'done', undefined, undefined],
        ['done', 'won', true, undefined],
      ]);
    });
  });

  it('puts a suggestion off until another week of answers is in', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const dismiss = () => as(tx, alice, (me) => me`select public.dismiss_fix_suggestion(${alice.fixId})`);
      await dismiss();
      // Nothing is suggested before it is done.
      expect(await fixOf(tx, alice.fixId)).toMatchObject({ dismissed_weeks: null });
      await setStatus(tx, alice, alice.fixId, 'done');
      await saveEvidence(tx, alice.fixId, true, 3);
      await dismiss();
      expect(await fixOf(tx, alice.fixId)).toMatchObject({ status: 'done', dismissed_weeks: 3 });
    });
  });

  it('has one fix at a time for a page: a won one makes room for the next', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const first = await createFix(tx, alice, { pageId: alice.pageId });
      await setStatus(tx, alice, first, 'won', 'Listed on 14 Oct');
      const second = await createFix(tx, alice, { pageId: alice.pageId });
      expect(second).not.toBe(first);
      expect((await refusal(setStatus(tx, alice, first, 'done'))).hint).toBe('fix_exists');
      expect((await refusal(setStatus(tx, alice, second, 'finished'))).hint).toBe('fix_status');
    });
  });
});

describe('a page a person marks “names us” (F5-05)', () => {
  it('counts as naming the client until the mark is taken back, and is then read again', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const mark = (names: boolean) =>
        as(tx, alice, (me) => me`select public.mark_page_names_us(${alice.pageId}, ${names})`);
      const page = async () => {
        const [row] = await tx`
          select verdict, decided_by, snippet, resolved_at is not null as resolved, names_us_by, checked_at
          from public.source_pages where id = ${alice.pageId}`;
        return row;
      };
      await mark(true);
      expect(await page()).toMatchObject({
        verdict: 'names_you',
        decided_by: 'person',
        snippet: null,
        resolved: true,
        names_us_by: alice.user.id,
      });
      // A page with a person's word on it is not read over it.
      const check = as(tx, alice, (me) => me`select public.request_page_check(${alice.pageId})`);
      expect((await refusal(check)).hint).toBe('page_class');
      await mark(true);

      await mark(false);
      expect(await page()).toMatchObject({
        verdict: null,
        decided_by: null,
        resolved: false,
        checked_at: null,
      });
      expect(await openRequests(tx, alice)).toEqual([
        { kind: 'page_check', page_id: alice.pageId, fix_id: null, fresh: false, mine: true },
      ]);
      const log = await tx<{ action: string }[]>`
        select action from public.audit_log where workspace_id = ${alice.ws.id} and entity = 'page' order by id`;
      expect(log.map((row) => row.action)).toEqual(['page.marked_names_client', 'page.mark_removed']);
    });
  });

  it('is only ever somebody else’s page', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      await tx`update public.source_pages set class = 'own' where id = ${alice.pageId}`;
      const mark = as(tx, alice, (me) => me`select public.mark_page_names_us(${alice.pageId}, true)`);
      expect((await refusal(mark)).hint).toBe('page_class');
      expect((await refusal(createFix(tx, alice, { pageId: alice.pageId }))).hint).toBe('fix_page');
    });
  });

  it('never says a page leaves the client out without its proof', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      await expect(
        tx.savepoint((sp) => sp`update public.source_pages set snippet = null where id = ${alice.pageId}`),
      ).rejects.toThrow(/source_pages_proof/);
    });
  });
});

describe('asking the worker (F5-04, F5-07, F5-10)', () => {
  it('reads a page afresh for a person, even when the schedule had asked for it first', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      await tx`
        insert into public.source_requests (workspace_id, project_id, kind, page_id)
        values (${alice.ws.id}, ${alice.rows.projectId}, 'page_check', ${alice.pageId})`;
      await as(tx, alice, (me) => me`select public.request_page_check(${alice.pageId})`);
      const requests = await tx<{ fresh: boolean; requested_by: string | null }[]>`
        select fresh, requested_by from public.source_requests
        where page_id = ${alice.pageId} and state = 'pending'`;
      expect([...requests]).toEqual([{ fresh: true, requested_by: null }]);
    });
  });

  it('files one open request for each page, site and brief', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const ask = () =>
        as(tx, alice, async (me) => {
          await me`select public.request_page_check(${alice.pageId})`;
          await me`select public.request_site_check(${alice.rows.projectId})`;
          await me`select public.request_fix_brief(${alice.fixId})`;
        });
      await ask();
      await ask();
      expect(await openRequests(tx, alice)).toEqual([
        { kind: 'page_check', page_id: alice.pageId, fix_id: null, fresh: true, mine: true },
        { kind: 'site_check', page_id: null, fix_id: null, fresh: true, mine: true },
        { kind: 'brief', page_id: null, fix_id: alice.fixId, fresh: false, mine: true },
      ]);
      // Once done, the page can be asked for again.
      await tx`update public.source_requests set state = 'done', finished_at = now() where kind = 'page_check'
               and project_id = ${alice.rows.projectId}`;
      await ask();
      const [{ pages } = { pages: 0 }] = await tx<{ pages: number }[]>`
        select count(*)::int as pages from public.source_requests
        where project_id = ${alice.rows.projectId} and kind = 'page_check'`;
      expect(pages).toBe(2);
    });
  });

  it('takes so many an hour from a workspace, and the schedule’s own do not count', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const bob = await customer(tx, 'bob');
      const file = (c: Customer, count: number, by: string | null) => tx`
        insert into public.source_requests (workspace_id, project_id, kind, state, requested_by)
        select ${c.ws.id}::uuid, ${c.rows.projectId}::uuid, 'site_check', 'done', ${by}::uuid
        from generate_series(1, ${count}::int)`;
      const ask = (c: Customer) =>
        as(tx, c, (me) => me`select public.request_site_check(${c.rows.projectId})`);
      await file(alice, 40, null);
      await file(alice, 9, alice.user.id);
      await ask(alice);
      await tx`update public.source_requests set state = 'done' where project_id = ${alice.rows.projectId}`;
      expect(await refusal(ask(alice))).toMatchObject({
        hint: 'source_rate',
        detail: { kind: 'site_check', limit: 10 },
      });
      await ask(bob);
      await tx`update public.source_requests set created_at = now() - interval '61 minutes'
               where project_id = ${alice.rows.projectId}`;
      await ask(alice);
    });
  });

  it('is refused once the trial has ended, and what is there can still be changed (S07-04)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const call = (work: (me: Tx) => Promise<unknown>) => refusal(as(tx, alice, work));
      const mark = (names: boolean) => (me: Tx) =>
        me`select public.mark_page_names_us(${alice.pageId}, ${names})`;
      await as(tx, alice, mark(true));
      await tx`
        update public.workspaces
        set plan_id = 'trial', plan_started_at = now() - interval '15 days', plan_ends_at = now() - interval '1 day'
        where id = ${alice.ws.id}`;
      const refused = [
        await call((me) => me`select public.request_site_check(${alice.rows.projectId})`),
        await call((me) => me`select public.request_fix_brief(${alice.fixId})`),
        await call(mark(false)),
        await refusal(createFix(tx, alice)),
      ];
      expect(refused.map((error) => error.hint)).toEqual(Array(4).fill('plan_ended'));
      expect(await openRequests(tx, alice)).toEqual([]);
      const [page] = await tx<{ verdict: string }[]>`
        select verdict from public.source_pages where id = ${alice.pageId}`;
      expect(page!.verdict).toBe('names_you');

      await as(
        tx,
        alice,
        (me) => me`select public.update_fix(${alice.fixId}, 'Get listed after all', null, null, '')`,
      );
      await setStatus(tx, alice, alice.fixId, 'done');
      expect(await fixOf(tx, alice.fixId)).toMatchObject({ title: 'Get listed after all', status: 'done' });

      await tx`update public.workspaces set plan_id = null, plan_started_at = null, plan_ends_at = null
               where id = ${alice.ws.id}`;
      const check = await call((me) => me`select public.request_site_check(${alice.rows.projectId})`);
      expect(check.hint).toBe('no_plan');
    });
  });
});
