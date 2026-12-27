import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  fillPipeline,
  fillWorkspace,
  inRolledBackTransaction,
  sha256Hex,
  type TestUser,
  type Tx,
} from './support';

// Step 04's tables (sections 4.2, 4.6 to 4.8; SP-05, SP-08, SP-16, SP-31). Answers are shared across
// customers, so a person reads one only through a link of their own workspace, and nothing they can
// read names the task, the raw file or the cost behind it. The workers' tables are refused to every
// signed-in person; the operations tables and actions belong to the founders in platform_admins.
// Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DENIED = /permission denied/;

async function customer(tx: Tx, name: string, workspace: string) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', workspace);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { user, ws, rows };
}

/** Links a project's run to an answer that already exists, as the collector does for a shared unit. */
async function linkExisting(
  tx: Tx,
  workspaceId: string,
  rows: { readonly projectId: string; readonly promptId: string },
  task: { readonly taskId: string; readonly answerId: string },
) {
  const [check] = await tx<{ id: string }[]>`
    insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
    values (${workspaceId}, ${rows.projectId}, ${rows.promptId}, date_trunc('hour', now()), 12) returning id`;
  await tx`
    insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                     cache_key, task_id, answer_id, answered_at)
    select ${workspaceId}, ${rows.projectId}, ${rows.promptId}, ${check!.id}, engine, run_index, cache_key,
           task_id, id, now()
    from public.answers where id = ${task.answerId}`;
  return check!.id;
}

describe('shared answers (SP-16, F3-01)', () => {
  it('lets each workspace read a shared answer through its own link, and see only its own link', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const shared = await fillPipeline(tx, alice.ws.id, alice.rows);
      await linkExisting(tx, bob.ws.id, bob.rows, shared);

      for (const { user, ws } of [alice, bob]) {
        const answers = await asUser(tx, user, (as) => as`select id, markdown from public.answers`);
        expect(answers).toEqual([{ id: shared.answerId, markdown: 'Corvana is a CRM.' }]);
        const links = await asUser(
          tx,
          user,
          (as) => as`select workspace_id from public.answer_links where answer_id = ${shared.answerId}`,
        );
        expect(links).toEqual([{ workspace_id: ws.id }]);
      }
    });
  });

  it('hides an answer that none of the person’s workspaces links to', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const theirs = await fillPipeline(tx, bob.ws.id, bob.rows);
      expect(await asUser(tx, alice.user, (as) => as`select id from public.answers`)).toEqual([]);
      expect(
        await asUser(tx, alice.user, (as) => as`select id from public.answers where id = ${theirs.answerId}`),
      ).toEqual([]);
    });
  });

  it('stops showing the answers to a suspended member', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const member = await createUser(tx, 'member');
      await tx`insert into public.members (workspace_id, user_id, role) values (${alice.ws.id}, ${member.id}, 'member')`;
      await fillPipeline(tx, alice.ws.id, alice.rows);
      expect(await asUser(tx, member, (as) => as`select id from public.answers`)).toHaveLength(1);
      await tx`update public.members set status = 'suspended' where user_id = ${member.id}`;
      expect(await asUser(tx, member, (as) => as`select id from public.answers`)).toHaveLength(0);
      expect(await asUser(tx, member, (as) => as`select id from public.checks`)).toHaveLength(0);
    });
  });

  it('never shows a customer the task, raw file, cache key or cost behind an answer', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      await fillPipeline(tx, alice.ws.id, alice.rows);
      const hidden = {
        answers: [
          'task_id',
          'cache_key',
          'raw_object_key',
          'raw_bytes',
          'cost_micros',
          'currency',
          'status_message',
        ],
        answer_links: ['task_id', 'cache_key'],
        usage_events: ['cost_micros', 'currency', 'answer_id', 'source'],
      };
      for (const [table, columns] of Object.entries(hidden)) {
        for (const column of columns) {
          await expect(
            asUser(tx, alice.user, (as) => as`select ${as(column)} from ${as(`public.${table}`)}`),
            `${table}.${column}`,
          ).rejects.toThrow(DENIED);
        }
      }
      // What F2, F3 and the usage meter need is readable.
      const [answer] = await asUser(
        tx,
        alice.user,
        (as) => as`select engine, model_label, status, citations, captured_at from public.answers`,
      );
      expect(answer).toMatchObject({ engine: 'chatgpt', model_label: 'gpt-6', status: 'ok' });
      const usage = await asUser(tx, alice.user, (as) => as`select kind, quantity from public.usage_events`);
      expect(usage).toEqual([{ kind: 'answer', quantity: 1 }]);
    });
  });

  it('lets no customer write to any step 04 table', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const own = await fillPipeline(tx, alice.ws.id, alice.rows);
      const writes = [
        (as: Tx) => as`update public.answers set markdown = 'forged' where id = ${own.answerId}`,
        (as: Tx) => as`delete from public.answers where id = ${own.answerId}`,
        (as: Tx) =>
          as`update public.checks set status = 'complete', closed_at = now() where id = ${own.checkId}`,
        (as: Tx) =>
          as`update public.answer_links set answer_id = null, answered_at = null where id = ${own.linkId}`,
        (as: Tx) => as`delete from public.usage_events`,
        (as: Tx) =>
          as`insert into public.usage_events (workspace_id, kind, source) values (${alice.ws.id}, 'answer', 'forged')`,
      ];
      for (const write of writes) {
        await expect(asUser(tx, alice.user, write)).rejects.toThrow(DENIED);
      }
    });
  });
});

describe('the workers’ tables', () => {
  it('refuses tasks, pages, page fetches and robots.txt to every signed-in person', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      await fillPipeline(tx, alice.ws.id, alice.rows);
      for (const table of ['tasks', 'pages', 'page_fetches', 'robots_cache']) {
        await expect(
          asUser(tx, alice.user, (as) => as`select * from ${as(`public.${table}`)}`),
          table,
        ).rejects.toThrow(DENIED);
      }
    });
  });
});

describe('the database rules the workers rely on (SP-08, section 4.6)', () => {
  const task = (tx: Tx, uniqueKey: string, cacheKey = sha256Hex(uniqueKey)) =>
    tx`insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                 language_code, device)
       values (${uniqueKey}, 'gemini', 'standard', 1, ${cacheKey}, 'best crm', 2356, 'en', 'desktop')
       returning id`;

  it('keeps one task per unique key, so a re-sent job posts nothing twice', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const key = `${sha256Hex('same question')}.r1.a1`;
      await task(tx, key, sha256Hex('same question'));
      await expect(tx.savepoint((sp) => task(sp, key, sha256Hex('same question')))).rejects.toThrow(
        /tasks_unique_key_key/,
      );
      const inserted = await tx`
        insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                  language_code, device)
        values (${key}, 'gemini', 'standard', 1, ${sha256Hex('same question')}, 'best crm', 2356, 'en', 'desktop')
        on conflict (unique_key) do nothing returning id`;
      expect(inserted).toHaveLength(0);
    });
  });

  it('keeps one answer per task, one link per run of a check and one usage event per source', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const rows = await fillPipeline(tx, alice.ws.id, alice.rows);
      await expect(
        tx.savepoint(
          (
            sp,
          ) => sp`insert into public.answers (task_id, provider, engine, location_code, language_code, device,
                                                prompt_text, cache_key, run_index, status, raw_object_key, raw_bytes)
                     select task_id, provider, engine, location_code, language_code, device, prompt_text, cache_key,
                            run_index, 'error', raw_object_key, raw_bytes
                     from public.answers where id = ${rows.answerId}`,
        ),
      ).rejects.toThrow(/answers_task_id_key/);
      await expect(
        tx.savepoint(
          (
            sp,
          ) => sp`insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine,
                                                     run_index, cache_key, task_id)
                     select workspace_id, project_id, prompt_version_id, check_id, engine, run_index, cache_key, task_id
                     from public.answer_links where id = ${rows.linkId}`,
        ),
      ).rejects.toThrow(/answer_links_check_run_key/);
      await expect(
        tx.savepoint(
          (sp) => sp`insert into public.usage_events (workspace_id, kind, source)
                     values (${alice.ws.id}, 'answer', ${`answer_link:${rows.linkId}`})`,
        ),
      ).rejects.toThrow(/usage_events_source_key/);
    });
  });

  it('refuses an "ok" answer with no text, and a closed check with no close time', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const rows = await fillPipeline(tx, alice.ws.id, alice.rows);
      await expect(
        tx.savepoint((sp) => sp`update public.answers set markdown = '' where id = ${rows.answerId}`),
      ).rejects.toThrow(/answers_ok_has_text/);
      await tx`update public.answers set status = 'no_answer', markdown = '' where id = ${rows.answerId}`;
      await expect(
        tx.savepoint((sp) => sp`update public.checks set status = 'complete' where id = ${rows.checkId}`),
      ).rejects.toThrow(/checks_closed_state/);
      await expect(
        tx.savepoint((sp) => sp`update public.checks set runs_returned = 13 where id = ${rows.checkId}`),
      ).rejects.toThrow(/checks_runs_range/);
    });
  });

  it('keeps a link inside its own workspace’s project and check', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const theirs = await fillPipeline(tx, bob.ws.id, bob.rows);
      // Alice's workspace with Bob's check: the composite foreign keys refuse it, even for the workers.
      await expect(
        tx.savepoint(
          (
            sp,
          ) => sp`insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine,
                                                     run_index, cache_key, task_id)
                     values (${alice.ws.id}, ${alice.rows.projectId}, ${alice.rows.promptId}, ${theirs.checkId},
                             'gemini', 1, ${sha256Hex('x')}, ${theirs.taskId})`,
        ),
      ).rejects.toThrow(/foreign key/);
    });
  });
});

describe('the founders’ operations tables and actions (SP-31, section 4.8)', () => {
  async function founders(tx: Tx) {
    const founder = await createUser(tx, 'founder');
    await tx`insert into public.platform_admins (user_id, note) values (${founder.id}, 'test founder')`;
    const alice = await customer(tx, 'alice', 'Northlight Digital');
    const [dead] = await tx<{ id: string }[]>`
      insert into public.dead_letters (queue, job_id, job_name, error, attempts)
      values ('collect', ${randomUUID()}, 'collect', 'DataForSEO answered 500', 8) returning id`;
    // The flag first, as the worker does it: its tests write the same two rows beside these, and in the other
    // order the two would wait for each other.
    await tx`insert into public.ops_flags (key, value) values ('submissions_paused', '{"code": 40200}')`;
    const [alert] = await tx<{ id: string }[]>`
      insert into public.ops_alerts (kind, message) values ('payment_required', 'DataForSEO needs a top-up')
      returning id`;
    await tx`insert into public.ops_snapshots (queues, balance_micros) values ('{}', 2500000)`;
    return { founder, alice: alice.user, deadId: dead!.id, alertId: alert!.id };
  }

  const counts = (tx: Tx, user: TestUser) =>
    asUser(
      tx,
      user,
      (as) => as<{ flags: number; alerts: number; snapshots: number; dead: number; admins: number }[]>`
        select (select count(*)::int from public.ops_flags) as flags,
               (select count(*)::int from public.ops_alerts) as alerts,
               (select count(*)::int from public.ops_snapshots) as snapshots,
               (select count(*)::int from public.dead_letters) as dead,
               (select count(*)::int from public.platform_admins) as admins`,
    );

  it('shows the operations tables to founders and to no one else', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { founder, alice } = await founders(tx);
      const [mine] = await counts(tx, founder);
      expect(mine).toMatchObject({ flags: 1, dead: 1, admins: 1 });
      expect(mine!.alerts).toBeGreaterThanOrEqual(1);
      expect(mine!.snapshots).toBeGreaterThanOrEqual(1);
      expect(await counts(tx, alice)).toEqual([{ flags: 0, alerts: 0, snapshots: 0, dead: 0, admins: 0 }]);
      await expect(
        asUser(tx, founder, (as) => as`update public.ops_flags set value = '{}'`),
        'founders act through the functions only',
      ).rejects.toThrow(DENIED);
    });
  });

  it('lets a founder ask once to retry or discard a dead letter, and no one else', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { founder, alice, deadId } = await founders(tx);
      await expect(
        asUser(tx, alice, (as) => as`select public.request_dead_letter_action(${deadId}, 'retry')`),
      ).rejects.toThrow(/Only the founders/);
      await expect(
        asUser(tx, founder, (as) => as`select public.request_dead_letter_action(${deadId}, 'replay')`),
      ).rejects.toThrow(/retry or discard/);
      await asUser(tx, founder, (as) => as`select public.request_dead_letter_action(${deadId}, 'retry')`);
      const [row] = await tx`select state, requested_by from public.dead_letters where id = ${deadId}`;
      expect(row).toEqual({ state: 'retry_requested', requested_by: founder.id });
      await expect(
        asUser(tx, founder, (as) => as`select public.request_dead_letter_action(${deadId}, 'discard')`),
      ).rejects.toThrow(/not waiting for a decision/);
    });
  });

  it('lets a founder resume paused submissions and resolve alerts, and tells anyone whether it is paused', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { founder, alice, alertId } = await founders(tx);
      const paused = async (user: TestUser) => {
        const [row] = await asUser(
          tx,
          user,
          (as) => as<{ paused: boolean }[]>`select public.collection_paused() as paused`,
        );
        return row!.paused;
      };
      expect(await paused(alice)).toBe(true);
      await expect(asUser(tx, alice, (as) => as`select public.resume_submissions()`)).rejects.toThrow(
        /Only the founders/,
      );
      await asUser(tx, founder, (as) => as`select public.resume_submissions()`);
      expect(await paused(alice)).toBe(false);
      const [alert] =
        await tx`select resolved_at is not null as resolved from public.ops_alerts where id = ${alertId}`;
      expect(alert).toEqual({ resolved: true });

      const [other] = await tx<{ id: string }[]>`
        insert into public.ops_alerts (kind, subject, message) values ('failure_rate', 'gemini', 'Gemini failing')
        returning id`;
      await expect(
        asUser(tx, alice, (as) => as`select public.resolve_ops_alert(${other!.id})`),
      ).rejects.toThrow(/Only the founders/);
      await asUser(tx, founder, (as) => as`select public.resolve_ops_alert(${other!.id})`);
      const [resolved] =
        await tx`select resolved_at is not null as resolved from public.ops_alerts where id = ${other!.id}`;
      expect(resolved).toEqual({ resolved: true });
    });
  });

  it('keeps one open alert per kind and subject', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const raise = (sp: Tx) =>
        sp`insert into public.ops_alerts (kind, subject, message) values ('queue_delay', 'collect', 'Slow')`;
      await raise(tx);
      await expect(tx.savepoint(raise)).rejects.toThrow(/ops_alerts_one_open/);
      await tx`update public.ops_alerts set resolved_at = now() where kind = 'queue_delay' and subject = 'collect'`;
      await raise(tx);
    });
  });

  it('gives the anonymous key none of the functions', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      for (const call of [
        (as: Tx) => as`select public.collection_paused()`,
        (as: Tx) => as`select public.resume_submissions()`,
        (as: Tx) => as`select public.resolve_ops_alert(${randomUUID()})`,
        (as: Tx) => as`select public.request_dead_letter_action(${randomUUID()}, 'retry')`,
      ]) {
        await expect(asAnon(tx, call)).rejects.toThrow(DENIED);
      }
    });
  });
});
