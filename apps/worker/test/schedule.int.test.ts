import { ENGINES, nextCheckAt, weeklySlotOf } from '@cq/core';
import {
  createUser,
  createWorkspace,
  fillWorkspace,
  inRolledBackTransaction,
  DATABASE_URL,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { checksDue } from '../src/pipeline/schedule';
import { submitDue } from '../src/pipeline/submit';
import { harness } from './harness';

// Step 08's `checks-due` job feeding step 04's submit job (section 4.1, F2-06): a project's weekly
// check posts prompt × 4 engines × 3 runs on the standard queue, each run 20 minutes after the
// last, one call per engine of up to 100 tasks.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const MINUTE = 60_000;

describe('checks-due and submit (F2-06)', () => {
  it('opens a 25-prompt project’s checks in its slot and posts their runs 20 minutes apart', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const user = await createUser(tx, 'scheduled');
      const ws = await createWorkspace(tx, user, 'agency', 'Scheduled agency');
      const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
      // Only this test's own questions, so no slot from another project can move them.
      await tx`update public.prompts set status = 'paused' where id = ${rows.promptId}`;
      const added = await tx<{ created_at: Date }[]>`
        insert into public.prompts (workspace_id, project_id, text, intent, language, country)
        select ${ws.id}, ${rows.projectId}, 'scheduled prompt ' || n || ' ' || gen_random_uuid(), 'discovery', 'en', 'IN'
        from generate_series(1, 25) n
        returning created_at`;
      const hour = nextCheckAt('weekly', weeklySlotOf(rows.projectId), new Date(added[0]!.created_at));

      const h = harness(tx);
      h.at(new Date(hour.getTime() + MINUTE));
      const opened = await checksDue(h.ctx);
      expect(opened.opened).toBeGreaterThanOrEqual(25);
      const [mine] = await tx<{ checks: number; runs: number }[]>`
        select count(distinct c.id)::int as checks, count(l.id)::int as runs
        from public.checks c join public.answer_links l on l.check_id = c.id
        where c.project_id = ${rows.projectId}`;
      expect(mine).toEqual({ checks: 25, runs: 300 });

      const postedAt = async (at: Date) => {
        h.at(at);
        await submitDue(h.ctx);
        const [row] = await tx<{ posted: number }[]>`
          select count(*)::int as posted from public.tasks t
          join public.answer_links l on l.task_id = t.id
          where l.project_id = ${rows.projectId} and t.state = 'posted'`;
        return row!.posted;
      };
      expect(await postedAt(new Date(hour.getTime() + MINUTE))).toBe(100);
      expect(await postedAt(new Date(hour.getTime() + 15 * MINUTE))).toBe(100);
      expect(await postedAt(new Date(hour.getTime() + 21 * MINUTE))).toBe(200);
      expect(await postedAt(new Date(hour.getTime() + 41 * MINUTE))).toBe(300);

      const posts = h.fake.calls.filter((call) => call.method === 'POST');
      for (const post of posts) expect((post.body as unknown[]).length).toBeLessThanOrEqual(100);
      for (const engine of ENGINES) expect(h.fake.postsTo(engine)).toHaveLength(3);
      for (const post of posts)
        for (const body of post.body as { priority: number }[]) expect(body.priority).toBe(1);
    });
    // 300 runs, posted in four rounds: up to 13 s on CI's runner beside the other test files.
  }, 60_000);
});
