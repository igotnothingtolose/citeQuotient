import { ENGINES } from '@cq/core';
import { DATABASE_URL, createUser, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { collectTask } from '../src/pipeline/collect';
import { sweep } from '../src/pipeline/recovery';
import { submitDue } from '../src/pipeline/submit';
import {
  SMOKE_WORKSPACES,
  founderId,
  prepareSmoke,
  smokeReport,
  startSmoke,
  watchSmoke,
} from '../src/smoke/smoke';
import { NOW, harness, minutes } from './harness';

// `pnpm pipeline:smoke` against the database, with the worker's jobs and a fake DataForSEO answering
// from the stored fixtures: what the founders' staging run does, without spending anything.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const tagOf = (body: unknown) => (body as { tag?: string }).tag ?? '';

async function founder(tx: Tx) {
  const user = await createUser(tx, 'founder');
  await tx`insert into public.platform_admins (user_id, note) values (${user.id}, 'smoke test')`;
  return user;
}

describe('pnpm pipeline:smoke (step 04 testing instructions 2 to 4)', () => {
  it('runs 2 prompts x 4 engines x 3 runs for two workspaces: 24 tasks serve 48 links, all collected', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const user = await founder(tx);
      const ownerId = await founderId(tx, user.email.toUpperCase());
      expect(ownerId).toBe(user.id);
      const projects = await prepareSmoke(tx, user.id);
      expect(projects).toHaveLength(2);
      expect(projects.every((project) => project.prompts.length === 2)).toBe(true);
      // Found again next time, not made again.
      expect(await prepareSmoke(tx, user.id)).toEqual(projects);
      const owned = await tx<{ name: string }[]>`
        select w.name from public.workspaces w join public.members m on m.workspace_id = w.id
        where m.user_id = ${user.id} and m.role = 'owner' order by w.name`;
      expect(owned.map((row) => row.name)).toEqual([...SMOKE_WORKSPACES]);

      const run = await startSmoke(tx, projects, NOW);
      expect(run).toMatchObject({ newTasks: 24, links: 48 });
      expect(run.taskIds).toHaveLength(24);
      expect(run.checkIds).toHaveLength(4);

      // The worker posts them on the standard queue; half the pingbacks arrive, and the sweeper
      // fetches the rest, as when the pingback service is stopped mid-run.
      const h = harness(tx);
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 24, failed: 0 });
      const posted = [...h.fake.posted];
      expect(posted.every(([, task]) => (task.body as { priority?: number }).priority === 1)).toBe(true);
      for (const [id] of posted) h.fake.ready(id);
      for (const [id, task] of posted.slice(0, 12)) {
        await collectTask(h.ctx, { taskId: id, tag: tagOf(task.body), receivedAt: minutes(2).toISOString() });
      }
      h.at(minutes(16));
      expect(await sweep(h.ctx)).toMatchObject({ queued: 12 });
      for (const job of h.collects.splice(0)) await collectTask(h.ctx, job.data);

      const lines: string[] = [];
      const status = await watchSmoke(tx, run, {
        timeoutMs: 60_000,
        everyMs: 15_000,
        now: () => minutes(20),
        sleep: () => Promise.resolve(),
        log: (line) => lines.push(line),
      });
      expect(lines).toHaveLength(1);
      expect(status.checks).toEqual({ complete: 4, partial: 0, open: 0 });
      expect(status.tasks).toEqual({ pending: 0, posting: 0, posted: 0, collected: 24, failed: 0 });
      expect(status.pingbacks).toBe(12);
      expect(status.links).toEqual({ total: 48, answered: 48 });
      expect(status.costMicros).toBe(28_800);
      for (const engine of ENGINES) expect(status.engines[engine].answers).toBe(6);
      expect(status.engines.chatgpt.models).toEqual({ 'gpt-6': 6 });
      expect(status.samples).toHaveLength(2);
      for (const sample of status.samples) {
        expect(sample.key).toMatch(/^raw\/dataforseo\/[a-z_]+\/2026\/12\/15\/[^/]+\.json$/);
        expect(await h.raw.get(sample.key)).not.toBeNull();
      }

      const report = smokeReport(status, run, minutes(20));
      expect(report[0]).toBe('Every check closed in about 20 min: 4 complete, 0 partial.');
      expect(report[1]).toBe(
        '24 DataForSEO tasks served 48 links (24 created by this smoke). Cost recorded: $0.0288.',
      );
      expect(report[2]).toBe(
        'Collected after a pingback: 12 of 24; the rest by the sweeper or the error log.',
      );
      expect(report).toContain('  chatgpt: 6 answers (6 ok); model gpt-6 (6).');
      expect(report.at(-3)).toBe(
        'Open these raw files in R2; each must have been written before its answer row:',
      );
    });
  });

  it('posts nothing new when asked again in the same hour: the tasks are shared', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const user = await founder(tx);
      const projects = await prepareSmoke(tx, user.id);
      const first = await startSmoke(tx, projects, NOW);
      const again = await startSmoke(tx, projects, minutes(10));
      expect(again).toMatchObject({ newTasks: 0, links: 48 });
      expect(new Set(again.taskIds)).toEqual(new Set(first.taskIds));
      const h = harness(tx);
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 24 });
      expect(h.fake.posted.size).toBe(24);
    });
  });

  it('stops watching when the wait runs out, writing a line only when something changes', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const user = await founder(tx);
      const run = await startSmoke(tx, await prepareSmoke(tx, user.id), NOW);
      let clock = NOW.getTime();
      const lines: string[] = [];
      const status = await watchSmoke(tx, run, {
        timeoutMs: 60_000,
        everyMs: 15_000,
        now: () => new Date(clock),
        sleep: (ms) => Promise.resolve(void (clock += ms)),
        log: (line) => lines.push(line),
      });
      expect(status.checks.open).toBe(4);
      expect(lines).toEqual([
        '09:10:00 UTC  Tasks: 24 waiting to post, 0 posted, 0 collected (0 after a pingback), 0 failed. ' +
          'Checks: 0 of 4 closed. Links answered: 0 of 48.',
      ]);
      expect(smokeReport(status, run, new Date(clock))[0]).toBe(
        'Stopped watching after about 1 min with 4 checks still open; the worker carries on.',
      );
    });
  });

  it('belongs to a founder: a customer’s address is refused', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const customer = await createUser(tx, 'customer');
      expect(await founderId(tx, customer.email)).toBeNull();
    });
  });
});
