import { randomUUID } from 'node:crypto';
import { DAILY_CHECK_HOUR_UTC, nextCheckAt, weeklySlotOf } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { openDueChecks } from '../src/pipeline';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from './support';

// Step 08's scheduler against the real schema (section 4.1; F2-06, F2-07, SP-16, S07-04): which
// prompts it checks, in which hour, and that identical prompts share one set of tasks. Every test
// runs in a transaction that is rolled back; prompts are created at the transaction's start, so
// each test runs the scheduler at the next slot after that.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const MINUTE = 60_000;

async function customer(tx: Tx, name: string) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', `${name} agency`, 'growth');
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { user, ws, rows };
}

/** A prompt as the service role writes it; its text is unique to the test unless given. */
async function addPrompt(
  tx: Tx,
  ws: string,
  project: string,
  {
    text = `best crm ${randomUUID()}`,
    schedule = 'weekly',
    createdAt,
  }: { text?: string; schedule?: 'weekly' | 'daily'; createdAt?: Date } = {},
) {
  const [row] = await tx<{ id: string; created_at: Date }[]>`
    insert into public.prompts (workspace_id, project_id, text, intent, language, country, schedule, created_at)
    values (${ws}, ${project}, ${text}, 'discovery', 'en', 'IN', ${schedule},
            coalesce(${createdAt?.toISOString() ?? null}::timestamptz, now()))
    returning id, created_at`;
  return { id: row!.id, createdAt: new Date(row!.created_at) };
}

const checksOf = (tx: Tx, promptId: string) =>
  tx<{ id: string; scheduled_for: Date; runs_expected: number; status: string }[]>`
    select id, scheduled_for, runs_expected, status from public.checks where prompt_version_id = ${promptId}
    order by scheduled_for`;

const tasksOf = (tx: Tx, checkId: string) =>
  tx<{ id: string; engine: string; run_index: number; queue: string; state: string; not_before: Date }[]>`
    select t.id, t.engine, t.run_index, t.queue, t.state, t.not_before
    from public.answer_links l join public.tasks t on t.id = l.task_id
    where l.check_id = ${checkId}
    order by t.engine, t.run_index`;

describe('the tracking scheduler (F2-06)', () => {
  it('opens a weekly prompt’s check in its project’s slot: every engine, 3 runs, standard queue, spread', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ws, rows } = await customer(tx, 'weekly');
      const prompt = await addPrompt(tx, ws.id, rows.projectId);
      const hour = nextCheckAt('weekly', weeklySlotOf(rows.projectId), prompt.createdAt);

      await openDueChecks(tx, new Date(hour.getTime() + MINUTE));
      const [check, ...others] = await checksOf(tx, prompt.id);
      expect(others).toEqual([]);
      expect(check).toMatchObject({ runs_expected: 12, status: 'open' });
      expect(new Date(check!.scheduled_for).toISOString()).toBe(hour.toISOString());

      const tasks = await tasksOf(tx, check!.id);
      expect(tasks).toHaveLength(12);
      expect(new Set(tasks.map((task) => task.queue))).toEqual(new Set(['standard']));
      expect(new Set(tasks.map((task) => task.state))).toEqual(new Set(['pending']));
      const spread = [1, 2, 3].map((run) =>
        new Date(tasks.find((task) => task.run_index === run)!.not_before).getTime(),
      );
      expect(spread[1]! - spread[0]!).toBe(20 * MINUTE);
      expect(spread[2]! - spread[1]!).toBe(20 * MINUTE);

      // The next minute's run opens nothing new: checks and tasks are opened once.
      await openDueChecks(tx, new Date(hour.getTime() + 2 * MINUTE));
      expect(await checksOf(tx, prompt.id)).toHaveLength(1);
      expect(await tasksOf(tx, check!.id)).toHaveLength(12);
    });
  });

  it('catches up on a slot the worker missed, keeping the slot’s hour', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ws, rows } = await customer(tx, 'late');
      const prompt = await addPrompt(tx, ws.id, rows.projectId);
      const hour = nextCheckAt('weekly', weeklySlotOf(rows.projectId), prompt.createdAt);
      const late = new Date(hour.getTime() + 3 * 60 * MINUTE);

      await openDueChecks(tx, late);
      const [check] = await checksOf(tx, prompt.id);
      expect(new Date(check!.scheduled_for).toISOString()).toBe(hour.toISOString());
      const first = Math.min(
        ...(await tasksOf(tx, check!.id)).map((task) => new Date(task.not_before).getTime()),
      );
      expect(first).toBe(late.getTime());
    });
  });

  it('runs a daily prompt once a day on every engine, at the fixed hour', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ws, rows } = await customer(tx, 'daily');
      // Added at the coming midnight, whatever the hour is now: a prompt added during the daily hour
      // gets that hour's check too, which would make three.
      const midnight = new Date();
      midnight.setUTCHours(24, 0, 0, 0);
      const prompt = await addPrompt(tx, ws.id, rows.projectId, { schedule: 'daily', createdAt: midnight });
      const day1 = nextCheckAt('daily', 0, prompt.createdAt);
      expect(day1.getUTCHours()).toBe(DAILY_CHECK_HOUR_UTC);
      const day2 = new Date(day1.getTime() + 24 * 60 * MINUTE);

      await openDueChecks(tx, new Date(day1.getTime() + MINUTE));
      await openDueChecks(tx, new Date(day2.getTime() + MINUTE));
      const checks = await checksOf(tx, prompt.id);
      expect(checks.map((check) => new Date(check.scheduled_for).toISOString())).toEqual([
        day1.toISOString(),
        day2.toISOString(),
      ]);
      for (const check of checks) {
        expect(check.runs_expected).toBe(4);
        expect((await tasksOf(tx, check.id)).map((task) => task.run_index)).toEqual([1, 1, 1, 1]);
      }
    });
  });

  it('leaves paused prompts and projects, and workspaces whose plan does not track, unscheduled', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const paused = await customer(tx, 'paused-prompt');
      const pausedPrompt = await addPrompt(tx, paused.ws.id, paused.rows.projectId);
      await tx`update public.prompts set status = 'paused' where id = ${pausedPrompt.id}`;

      const project = await customer(tx, 'paused-project');
      const projectPrompt = await addPrompt(tx, project.ws.id, project.rows.projectId);
      await tx`update public.projects set status = 'paused' where id = ${project.rows.projectId}`;

      // A trial or pilot that has ended, and a workspace without a plan, track nothing (S07-04).
      const ended = await customer(tx, 'ended-plan');
      const endedPrompt = await addPrompt(tx, ended.ws.id, ended.rows.projectId);
      await tx`update public.workspaces set plan_ends_at = now() - interval '1 day' where id = ${ended.ws.id}`;

      const none = await customer(tx, 'no-plan');
      const nonePrompt = await addPrompt(tx, none.ws.id, none.rows.projectId);
      // A workspace without a plan has no plan dates either (the workspaces_plan_dates check).
      await tx`update public.workspaces set plan_id = null, plan_started_at = null, plan_ends_at = null
               where id = ${none.ws.id}`;

      for (const [who, prompt] of [
        [paused, pausedPrompt],
        [project, projectPrompt],
        [ended, endedPrompt],
        [none, nonePrompt],
      ] as const) {
        const hour = nextCheckAt('weekly', weeklySlotOf(who.rows.projectId), prompt.createdAt);
        await openDueChecks(tx, new Date(hour.getTime() + MINUTE));
        expect(await checksOf(tx, prompt.id)).toEqual([]);
      }
    });
  });
});

describe('shared prompts (F2-07, SP-16)', () => {
  it('places a second project’s identical prompt in the first one’s hour, sharing one set of tasks', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const text = `which crm works with tally ${randomUUID()}`;
      const first = await customer(tx, 'first');
      const a = await addPrompt(tx, first.ws.id, first.rows.projectId, { text });
      // The scheduler sees the question for the first time: it takes the first project's slot.
      await openDueChecks(tx, a.createdAt);

      const second = await customer(tx, 'second');
      const b = await addPrompt(tx, second.ws.id, second.rows.projectId, { text });
      const hour = nextCheckAt('weekly', weeklySlotOf(first.rows.projectId), b.createdAt);
      await openDueChecks(tx, new Date(hour.getTime() + MINUTE));

      const inHour = (check: { scheduled_for: Date }) =>
        new Date(check.scheduled_for).toISOString() === hour.toISOString();
      const checkA = (await checksOf(tx, a.id)).find(inHour);
      const checkB = (await checksOf(tx, b.id)).find(inHour);
      expect(checkA).toBeDefined();
      expect(checkB).toBeDefined();
      const tasksA = (await tasksOf(tx, checkA!.id)).map((task) => task.id).sort();
      const tasksB = (await tasksOf(tx, checkB!.id)).map((task) => task.id).sort();
      expect(tasksA).toHaveLength(12);
      expect(tasksB).toEqual(tasksA);
      // Each project still has its own check and links: neither can see the other's (SP-16).
      expect(checkA!.id).not.toBe(checkB!.id);
    });
  });

  it('hides the slots from signed-in people and the anonymous key', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { user, ws, rows } = await customer(tx, 'curious');
      const prompt = await addPrompt(tx, ws.id, rows.projectId);
      await openDueChecks(tx, prompt.createdAt);
      await expect(asUser(tx, user, (as) => as`select * from public.schedule_slots`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(asAnon(tx, (as) => as`select * from public.schedule_slots`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });
});

describe('branded prompts at check time (F2-03, decision S08-03)', () => {
  const marksOf = (tx: Tx, promptId: string) =>
    tx<{ is_branded: boolean }[]>`select is_branded from public.checks where prompt_version_id = ${promptId}
                                  order by scheduled_for`;

  it('marks a prompt again by the client’s names before its check, and the check keeps the mark', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { user, ws, rows } = await customer(tx, 'remark');
      // Saved without the mark, as a direct write could: one names the client, one its Devanagari alias.
      const latin = await addPrompt(tx, ws.id, rows.projectId, {
        text: `is Corvana worth it ${randomUUID()}`,
      });
      const hindi = await addPrompt(tx, ws.id, rows.projectId, { text: `कोर्वाना की कीमत ${randomUUID()}` });
      const hour = nextCheckAt('weekly', weeklySlotOf(rows.projectId), hindi.createdAt);

      const summary = await openDueChecks(tx, new Date(hour.getTime() + MINUTE));
      expect(summary.remarked).toBe(2);
      for (const prompt of [latin, hindi]) {
        const [row] = await tx<{ is_branded: boolean }[]>`
          select is_branded from public.prompts where id = ${prompt.id}`;
        expect(row?.is_branded).toBe(true);
        expect(await marksOf(tx, prompt.id)).toEqual([{ is_branded: true }]);
      }
      // The project's own prompt does not name the client.
      expect(await marksOf(tx, rows.promptId)).toEqual([{ is_branded: false }]);

      // Each re-marking is in the workspace's audit log, by the scheduler (no actor).
      const audit = await asUser(
        tx,
        user,
        (as) => as<{ action: string; actor_id: string | null; entity_id: string }[]>`
          select action, actor_id, entity_id from public.audit_log
          where workspace_id = ${ws.id} and entity = 'prompt' order by entity_id`,
      );
      expect(audit).toEqual(
        [latin.id, hindi.id]
          .sort()
          .map((id) => ({ action: 'prompt.marked_branded', actor_id: null, entity_id: id })),
      );
    });
  });

  it('keeps an opened check’s mark when its prompt is re-marked, and refuses to change it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { user, ws, rows } = await customer(tx, 'kept');
      // Not branded: only a new alias makes it so.
      const plain = await addPrompt(tx, ws.id, rows.projectId, {
        text: `is Halvex any good ${randomUUID()}`,
      });
      const hour = nextCheckAt('weekly', weeklySlotOf(rows.projectId), plain.createdAt);
      await openDueChecks(tx, new Date(hour.getTime() + MINUTE));
      expect(await marksOf(tx, plain.id)).toEqual([{ is_branded: false }]);

      // A member adds "Halvex" as an alias and the app re-marks the prompt, as Project setup does.
      await asUser(tx, user, async (as) => {
        await as`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
                 values (${ws.id}, ${rows.clientBrandId}, 'Halvex', 'latin')`;
        await as`update public.prompts set is_branded = true where id = ${plain.id}`;
      });
      expect(await marksOf(tx, plain.id)).toEqual([{ is_branded: false }]);
      await expect(
        tx.savepoint(
          (sp) => sp`update public.checks set is_branded = true where prompt_version_id = ${plain.id}`,
        ),
      ).rejects.toThrow(/keeps the mark/);

      // Its next check is branded.
      await openDueChecks(tx, new Date(hour.getTime() + 7 * 24 * 60 * MINUTE + MINUTE));
      expect(await marksOf(tx, plain.id)).toEqual([{ is_branded: false }, { is_branded: true }]);
      const [audit] = await asUser(
        tx,
        user,
        (as) => as<{ action: string; actor_id: string | null }[]>`
          select action, actor_id from public.audit_log where entity_id = ${plain.id}`,
      );
      expect(audit).toEqual({ action: 'prompt.marked_branded', actor_id: user.id });
    });
  });
});
