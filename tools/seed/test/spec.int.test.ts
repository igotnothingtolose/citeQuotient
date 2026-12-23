import { randomUUID } from 'node:crypto';
import {
  ENGINES,
  clientLabelCounts,
  findMetric,
  formatMetric,
  rivalSummary,
  storedCellOf,
  storedNewBrandCounts,
  type MetricRow,
} from '@cq/core';
import { metricProject, projectExtractions, projectForExtraction } from '@cq/db/pipeline';
import { extractionRecord, readLlmRecord } from '@cq/extraction';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { NORTHLIGHT, PEOPLE, type PersonKey } from '../src/data';
import { LOCAL_DATABASE_URL } from '../src/env';
import { storedWeek } from '../src/metrics';
import { writeWorkspace, type SeedSummary } from '../src/seed';
import { SPEC_CLIENTS, SPEC_WEEKS, specExtractor } from '../src/spec';
import {
  SPEC_EXTRACTOR,
  growthSizingWorkspace,
  specScheduledFor,
  writeGrowthSizing,
  writeSpecClient,
} from '../src/spec-seed';

/*
 * `pnpm seed:spec` against the local database (step 08 section 8, instruction 1; step 11 section 8,
 * instruction 1): section 5's fixtures written into a Northlight workspace made as `pnpm seed` makes
 * it, stored as collected answers and computed by the metrics job's own functions, twice. Everything
 * runs in a transaction that is rolled back. Needs Postgres only.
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

/** A Northlight workspace like the seed's, under its own name and a fresh Owner. */
async function northlight(tx: Tx): Promise<{ workspaceId: string; ownerId: string }> {
  const suffix = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  await tx`insert into auth.users (id, email, aud, role)
           values (${ownerId}, ${`spec-test.${suffix}@example.com`}, 'authenticated', 'authenticated')`;
  const people = Object.fromEntries(Object.keys(PEOPLE).map((key) => [key, ownerId])) as Record<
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
  const name = `Spec test ${suffix}`;
  await writeWorkspace(tx, people, { ...NORTHLIGHT, name, members: [], pendingInvites: [] }, summary);
  const [workspace] = await tx<{ id: string }[]>`select id from public.workspaces where name = ${name}`;
  return { workspaceId: workspace!.id, ownerId };
}

const week = SPEC_WEEKS[1];

describe('pnpm seed:spec (step 08 section 5)', () => {
  it('stores the fixtures as collected answers and computes section 5’s numbers, the same twice', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await rolledBack(async (tx) => {
      const { workspaceId } = await northlight(tx);
      const now = new Date('2026-12-07T09:00:00Z');
      const corvanaSpec = SPEC_CLIENTS.find((each) => each.project === 'Corvana CRM')!;
      const first = await writeSpecClient(tx, workspaceId, corvanaSpec, now);
      // 28 prompts × 2 weeks; every engine × 3 runs.
      expect([first.checks, first.answers]).toEqual([56, 672]);
      const again = await writeSpecClient(tx, workspaceId, corvanaSpec, now);
      expect(again).toEqual({ ...first, metricRows: again.metricRows });
      expect(again.metricRows).toBe(first.metricRows);

      const projectId = first.projectId;
      const [counts] = await tx<{ checks: number; answers: number; extractions: number; tasks: number }[]>`
        select (select count(*)::int from public.checks where project_id = ${projectId}) as checks,
               (select count(*)::int from public.answer_links where project_id = ${projectId}) as answers,
               (select count(*)::int from public.extractions
                 where project_id = ${projectId} and extractor_version = ${SPEC_EXTRACTOR}) as extractions,
               (select count(*)::int from public.tasks t
                 join public.answer_links l on l.task_id = t.id
                 where l.project_id = ${projectId} and t.state = 'collected') as tasks`;
      // Only answers that came back with text are extracted: 5 empty runs in the week before, 7 this week.
      expect(counts).toEqual({ checks: 56, answers: 672, extractions: 672 - 5 - 7, tasks: 672 });

      // Each check sits in the project's weekly slot, closed and complete, with its branded mark.
      const checks = await tx<{ scheduled_for: Date; status: string; is_branded: boolean }[]>`
        select scheduled_for, status, is_branded from public.checks where project_id = ${projectId}`;
      expect(new Set(checks.map((check) => check.scheduled_for.toISOString()))).toEqual(
        new Set(SPEC_WEEKS.map((each) => specScheduledFor(projectId, each).toISOString())),
      );
      expect(checks.every((check) => check.status === 'complete')).toBe(true);
      expect(checks.filter((check) => check.is_branded)).toHaveLength(6);

      // The stored numbers, read back as the app reads them.
      const rows: MetricRow[] = (await storedWeek(tx, projectId, week)).map(({ row }) => row);
      const client = (await metricProject(tx, projectId))!.clientBrandId!;
      const tile = (metric: 'mention_rate' | 'citation_rate') =>
        findMetric(rows, { week, metric, brand_id: client, engine: null })!.result;
      expect(tile('mention_rate')).toMatchObject({
        numerator: 112,
        denominator: 294,
        verdict: 'within_normal_swing',
      });
      expect(formatMetric('mention_rate', tile('mention_rate'))).toBe('38.1%');
      expect(tile('citation_rate')).toMatchObject({
        numerator: 67,
        denominator: 262,
        verdict: 'real_change',
      });
      const prompt = await storedWeek(tx, projectId, week);
      const cells = ENGINES.map((engine) => {
        const cell = prompt.find(
          ({ row, prompt: text }) =>
            text === 'best CRM for small business in India' &&
            row.grain === 'prompt' &&
            row.engine === engine &&
            row.metric === 'mention_rate' &&
            row.brand_id === client,
        )!.row.result;
        return `${cell.numerator} of ${cell.denominator}`;
      });
      expect(cells).toEqual(['2 of 3', '0 of 3', '3 of 3', '1 of 3']);

      // Step 11's section 5, from the stored cells: labels, a rival's gaps and the new-brand queue.
      const cellRows = rows.flatMap((row) => storedCellOf(row) ?? []).filter((cell) => !cell.branded);
      expect(clientLabelCounts(cellRows, client)).toEqual({ missing: 42, weak: 34, strong: 13, open: 11 });
      const [pipeloop] = await tx<{ id: string }[]>`
        select id from public.brands where project_id = ${projectId} and name = 'PipeLoop'`;
      const summary = rivalSummary(cellRows, pipeloop!.id, client);
      expect([summary.gaps.length, summary.gap_prompts]).toEqual([23, 14]);
      expect(summary.record).toMatchObject({ both: 24, rival_higher: 17 });
      const queue = storedNewBrandCounts(
        findMetric(rows, { week, metric: 'new_brands', brand_id: null, engine: null })!,
      )!;
      expect(queue.names.map(({ name, answers, prompts }) => [name, answers, prompts])).toEqual([
        ['Ledgerly', 16, 6],
        ['PipeLoop CRM', 12, 4],
        ['SaaSReviewHub', 9, 7],
      ]);

      // Nothing is left for the extract or metrics jobs to redo without the fixture's σ, and a
      // recompute, once a person changes a brand, starts from rows it would have written itself.
      const open = await tx`
        select id from public.metric_requests where project_id = ${projectId} and started_at is null
        union all
        select id from public.extraction_recomputes where project_id = ${projectId} and started_at is null`;
      expect(open).toEqual([]);
      const extractor = specExtractor((await projectForExtraction(tx, projectId))!);
      const page = await projectExtractions(tx, projectId, { after: null, limit: 100 });
      expect(page).toHaveLength(100);
      for (const { extraction, answer } of page) {
        const record = readLlmRecord(extraction.llm);
        expect(extractor.needsNewCall(answer, record)).toBe(false);
        const again = extractionRecord(extractor.remap(answer, record, 'complete'));
        const [row] = await tx<{ brands: unknown; new_brands: unknown; citations: unknown }[]>`
          select brands, new_brands, citations from public.extractions where id = ${extraction.id}`;
        expect(row).toEqual({
          brands: again.brands,
          new_brands: again.new_brands,
          citations: again.citations,
        });
      }

      // Halvora's real drop.
      const halvoraSpec = SPEC_CLIENTS.find((each) => each.project === 'Halvora Skincare')!;
      const halvora = await writeSpecClient(tx, workspaceId, halvoraSpec, now);
      const halvoraRows = (await storedWeek(tx, halvora.projectId, week)).map(({ row }) => row);
      const halvoraClient = (await metricProject(tx, halvora.projectId))!.clientBrandId!;
      expect(
        findMetric(halvoraRows, { week, metric: 'mention_rate', brand_id: halvoraClient, engine: null })!
          .result,
      ).toMatchObject({ numerator: 77, denominator: 360, verdict: 'real_change' });
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('writes a Growth-sized project: 270 weekly and 30 daily prompts on Agency Growth', async () => {
    await rolledBack(async (tx) => {
      const { ownerId } = await northlight(tx);
      await writeGrowthSizing(tx, ownerId);
      await writeGrowthSizing(tx, ownerId);
      const name = growthSizingWorkspace().name;
      const rows = await tx<{ plan_id: string; schedule: string; prompts: number }[]>`
        select w.plan_id, q.schedule, count(*)::int as prompts
        from public.workspaces w
        join public.members m on m.workspace_id = w.id and m.role = 'owner' and m.user_id = ${ownerId}
        join public.prompts q on q.workspace_id = w.id
        where w.name = ${name}
        group by w.plan_id, q.schedule
        order by q.schedule::text`;
      expect(rows).toEqual([
        { plan_id: 'growth', schedule: 'daily', prompts: 30 },
        { plan_id: 'growth', schedule: 'weekly', prompts: 270 },
      ]);
    });
  });
});
