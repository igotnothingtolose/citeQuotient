import { randomUUID } from 'node:crypto';
import { MemoryRawStore, rawObjectKey } from '@cq/adapters';
import { closeStaleChecks } from '@cq/db/pipeline';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PEOPLE, type PersonKey } from '../src/data';
import { LOCAL_DATABASE_URL } from '../src/env';
import {
  demoPrompts,
  extractImported,
  importAnswers,
  readRunFolder,
  type DemoWorkspace,
} from '../src/import';
import { REAL_DATA_DIR, realDataWorkspace } from '../src/real-data';
import { writeWorkspace, type SeedSummary } from '../src/seed';

/*
 * `pnpm import:fixtures` against the local database (step 04 acceptance criterion 1): the 360
 * stored answers go through the adapters and the pipeline's own steps into a demo workspace made
 * like step 03's real-data one. Everything runs in a transaction that is rolled back, so a seeded
 * database is left exactly as it was. Needs Postgres only: `pnpm db:start`, or CI's Supabase.
 */

const sql = postgres(process.env.DATABASE_URL?.trim() || LOCAL_DATABASE_URL, {
  max: 1,
  onnotice: () => undefined,
});

afterAll(async () => {
  await sql.end();
});

class RolledBack extends Error {}

type Tx = postgres.TransactionSql;

/** Runs `work` in a transaction that is always rolled back. */
async function rolledBack(work: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await work(tx);
      throw new RolledBack();
    });
  } catch (error) {
    if (!(error instanceof RolledBack)) throw error;
  }
}

/** A demo workspace like the seed's real-data one, under its own name and owner. */
async function demoWorkspace(tx: Tx): Promise<DemoWorkspace & { readonly id: string }> {
  const suffix = randomUUID().slice(0, 8);
  const owner = { id: randomUUID(), email: `import-test.${suffix}@example.com` };
  await tx`insert into auth.users (id, email, aud, role)
           values (${owner.id}, ${owner.email}, 'authenticated', 'authenticated')`;
  const people = Object.fromEntries(Object.keys(PEOPLE).map((key) => [key, owner.id])) as Record<
    PersonKey,
    string
  >;
  const summary: SeedSummary = {
    workspaces: 0,
    projects: 0,
    brands: 0,
    aliases: 0,
    facts: 0,
    prompts: 0,
    people: 0,
    reports: [],
  };
  const name = `Import test ${suffix}`;
  await writeWorkspace(tx, people, { ...realDataWorkspace(), name }, summary);
  expect(summary).toMatchObject({ projects: 3, prompts: 30 });
  const [workspace] = await tx<{ id: string }[]>`select id from public.workspaces where name = ${name}`;
  return { id: workspace!.id, name, ownerEmail: owner.email };
}

describe('pnpm import:fixtures (step 04 section 4.11)', () => {
  it('loads all 360 stored answers, 90 per engine, every raw file referenced, none posted', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const folder = readRunFolder(REAL_DATA_DIR);
    expect(folder.answers).toHaveLength(360);
    expect(folder.unanswered).toEqual([]);

    await rolledBack(async (tx) => {
      const workspace = await demoWorkspace(tx);
      const prompts = await demoPrompts(tx, workspace);
      expect([...prompts.values()].flat()).toHaveLength(30);
      const raw = new MemoryRawStore();

      const summary = await importAnswers(tx, folder.answers, prompts, raw);
      // A database that already holds these answers links them instead of storing them again.
      expect(summary.stored + summary.alreadyStored).toBe(360);
      expect(summary.checks).toBe(30);
      expect(summary.skippedPrompts).toEqual([]);
      expect(summary.perEngine).toEqual({ chatgpt: 90, gemini: 90, ai_overview: 90, ai_mode: 90 });

      // Every raw file is referenced by exactly one answer, under the collect job's key, as stored.
      const ids = folder.answers.map((answer) => answer.providerTaskId);
      const answers = await tx<
        { provider_task_id: string; engine: string; raw_object_key: string; model_label: string | null }[]
      >`
        select t.provider_task_id, a.engine, a.raw_object_key, a.model_label
        from public.answers a join public.tasks t on t.id = a.task_id
        where t.provider = 'dataforseo' and t.provider_task_id = any(${tx.array(ids)}::text[])`;
      expect(answers).toHaveLength(360);
      const byId = new Map(answers.map((answer) => [answer.provider_task_id, answer]));
      for (const answer of folder.answers) {
        const key = rawObjectKey(answer.engine, answer.providerTaskId, answer.postedAt);
        expect(byId.get(answer.providerTaskId)?.raw_object_key, answer.file).toBe(key);
        if (summary.stored === 360) expect(await raw.get(key), answer.file).toBe(answer.raw);
      }
      // The model label is stored on every answer that reports one (SP-36).
      const labels = (engine: string) => answers.filter((answer) => answer.engine === engine);
      expect(labels('chatgpt').every((answer) => answer.model_label === 'gpt-6')).toBe(true);
      expect(labels('gemini').every((answer) => answer.model_label !== null)).toBe(true);

      // Collected as the pipeline would have collected them: posted on the standard queue, no task
      // left pending for a worker to post (none was sent to DataForSEO).
      const tasks = await tx<{ state: string; queue: string; cost: number; posted: boolean }[]>`
        select state, queue, cost_micros::int as cost, posted_at is not null as posted
        from public.tasks where provider = 'dataforseo' and provider_task_id = any(${tx.array(ids)}::text[])`;
      expect(tasks).toHaveLength(360);
      expect(
        tasks.every((task) => task.state === 'collected' && task.queue === 'standard' && task.posted),
      ).toBe(true);
      expect(tasks.reduce((sum, task) => sum + task.cost, 0)).toBe(432_000);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Each of the 30 checks is complete with 4 engines x 3 runs, scheduled and posted when the
      // capture was; each run is linked and counted once.
      const checks = await tx<
        { status: string; runs_returned: number; scheduled_for: Date; posted_at: Date; text: string }[]
      >`
        select c.status, c.runs_returned, c.scheduled_for, c.posted_at, p.text
        from public.checks c join public.prompts p on p.id = c.prompt_version_id
        where c.workspace_id = ${workspace.id}`;
      expect(checks).toHaveLength(30);
      expect(checks.every((check) => check.status === 'complete' && check.runs_returned === 12)).toBe(true);
      for (const check of checks) {
        const times = folder.answers
          .filter((answer) => answer.request.prompt_text === check.text)
          .map((answer) => answer.postedAt.getTime());
        expect(check.scheduled_for.getTime(), check.text).toBe(Math.min(...times));
        expect(check.posted_at.getTime(), check.text).toBe(Math.min(...times));
      }
      const [links] = await tx<{ links: number; answered: number }[]>`
        select count(*)::int as links, count(answer_id)::int as answered
        from public.answer_links where workspace_id = ${workspace.id}`;
      expect(links).toEqual({ links: 360, answered: 360 });
      const [usage] = await tx<{ events: number; answers: number }[]>`
        select count(*)::int as events, coalesce(sum(quantity), 0)::int as answers
        from public.usage_events where workspace_id = ${workspace.id} and kind = 'answer'`;
      expect(usage).toEqual({ events: 360, answers: 360 });

      // Step 05: each answer is extracted for its project without a model: the alias stage and
      // the citation classes, labelled "LLM unavailable" or skipped by the skip rule. No LLM cost.
      const projectIds = [...new Set([...prompts.values()].flat().map((prompt) => prompt.projectId))];
      const extraction = await extractImported(tx, projectIds);
      expect(extraction.extracted).toBe(360);
      const extractions = await tx<
        { status: string; skipped: boolean; llm_model: string | null; engine: string }[]
      >`
        select e.status, (e.llm->>'skipped')::boolean as skipped, e.llm_model, a.engine
        from public.extractions e join public.answers a on a.id = e.answer_id
        where e.workspace_id = ${workspace.id}`;
      expect(extractions).toHaveLength(360);
      for (const row of extractions) {
        expect(row.llm_model).toBeNull();
        expect(row.status).toBe(row.skipped ? 'complete' : 'llm_unavailable');
        if (row.skipped) expect(row.engine).toBe('chatgpt');
      }
      const [llm] = await tx<{ events: number }[]>`
        select count(*)::int as events from public.usage_events
        where workspace_id = ${workspace.id} and kind = 'llm_call'`;
      expect(llm).toEqual({ events: 0 });
      expect(await extractImported(tx, projectIds)).toEqual({ extracted: 0, byStatus: {} });

      // Importing the same folder again stores nothing twice.
      const again = await importAnswers(tx, folder.answers, prompts, raw);
      expect(again).toMatchObject({ stored: 0, alreadyStored: 360, checks: 30 });
      const counts = async (workspaceId: string) => {
        const [row] = await tx<{ links: number; answered: number; usage: number }[]>`
          select (select count(*)::int from public.answer_links where workspace_id = ${workspaceId}) as links,
                 (select count(answer_id)::int from public.answer_links where workspace_id = ${workspaceId}) as answered,
                 (select count(*)::int from public.usage_events where workspace_id = ${workspaceId}) as usage`;
        return row;
      };
      expect(await counts(workspace.id)).toEqual({ links: 360, answered: 360, usage: 360 });

      // `pnpm seed` writes the demo workspace again, and .data/raw may have been cleared: the next
      // import links the new projects to the stored answers and writes the raw files again.
      await tx`delete from public.workspaces where id = ${workspace.id}`;
      const rewritten = await demoWorkspace(tx);
      const cleared = new MemoryRawStore();
      const relinked = await importAnswers(tx, folder.answers, await demoPrompts(tx, rewritten), cleared);
      expect(relinked).toMatchObject({ stored: 0, alreadyStored: 360, checks: 30 });
      expect(relinked.perEngine).toEqual({ chatgpt: 90, gemini: 90, ai_overview: 90, ai_mode: 90 });
      expect(await counts(rewritten.id)).toEqual({ links: 360, answered: 360, usage: 360 });
      for (const answer of folder.answers) {
        const key = rawObjectKey(answer.engine, answer.providerTaskId, answer.postedAt);
        expect(await cleared.get(key), answer.file).toBe(answer.raw);
      }
    });
    fetchSpy.mockRestore();
  }, 180_000);

  it('leaves a check missing runs open, for the worker to close as partial (F2-20)', async () => {
    const folder = readRunFolder(REAL_DATA_DIR);
    // A week of the repeat in which one run never came back: no raw file, so it is not imported.
    const week = folder.answers.filter(
      (answer) => answer.promptId === 'C01' && !(answer.engine === 'gemini' && answer.run === 2),
    );
    expect(week).toHaveLength(11);
    await rolledBack(async (tx) => {
      const workspace = await demoWorkspace(tx);
      const fresh = week.map((answer) => ({ ...answer, providerTaskId: randomUUID() }));
      // In an hour of its own, so it shares no unit with the stored capture.
      const later = fresh.map((answer) => ({
        ...answer,
        postedAt: new Date(answer.postedAt.getTime() + 7 * 24 * 3600_000),
        fetchedAt: new Date(answer.fetchedAt.getTime() + 7 * 24 * 3600_000),
      }));
      const summary = await importAnswers(tx, later, await demoPrompts(tx, workspace), new MemoryRawStore());
      expect(summary).toMatchObject({ stored: 11, checks: 1 });
      const [check] = await tx<{ id: string; status: string; runs_returned: number }[]>`
        select id, status, runs_returned from public.checks where workspace_id = ${workspace.id}`;
      expect(check).toMatchObject({ status: 'open', runs_returned: 11 });
      const closed = await closeStaleChecks(tx, new Date());
      expect(closed).toContainEqual({ id: check!.id, runs_returned: 11, runs_expected: 12 });
    });
  });

  it('skips prompts no demo project asks, such as the repeat’s US and UK prompts', async () => {
    const folder = readRunFolder(REAL_DATA_DIR);
    const london = folder.answers
      .filter((answer) => answer.promptId === 'B01')
      .map((answer) => ({
        ...answer,
        promptId: 'D01',
        providerTaskId: randomUUID(),
        request: { ...answer.request, prompt_text: 'best crm software for small business in london' },
      }));
    await rolledBack(async (tx) => {
      const workspace = await demoWorkspace(tx);
      const summary = await importAnswers(tx, london, await demoPrompts(tx, workspace), new MemoryRawStore());
      expect(summary).toMatchObject({ stored: 0, alreadyStored: 0, checks: 0, skippedPrompts: ['D01'] });
      expect(Object.values(summary.perEngine).every((count) => count === 0)).toBe(true);
      const [{ tasks } = { tasks: -1 }] = await tx<{ tasks: number }[]>`
        select count(*)::int as tasks from public.tasks
        where prompt_text = 'best crm software for small business in london'`;
      expect(tasks).toBe(0);
    });
  });
});
