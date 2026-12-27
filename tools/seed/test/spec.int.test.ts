import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { dataExportObjectKey, MemoryRawStore } from '@cq/adapters';
import { dayOf, meterRows } from '@cq/billing';
import {
  ENGINES,
  clientLabelCounts,
  findMetric,
  formatMetric,
  pageCoverage,
  periodDay,
  rivalSummary,
  storedCellOf,
  storedNewBrandCounts,
  type MetricRow,
  type PageVerdict,
  type PlanKind,
} from '@cq/core';
import { computeSources, metricProject, projectExtractions, projectForExtraction } from '@cq/db/pipeline';
import { extractionRecord, readLlmRecord } from '@cq/extraction';
import { readClientReport } from '@cq/reports';
import { SAMPLE_BRANDING, SAMPLE_MONTHLY } from '@cq/reports/sample';
import { readFixBrief, readFixEvidence, readNamed, readSiteFindings } from '@cq/source-gaps';
import { makeExports } from '@cq/worker/export';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { NORTHLIGHT, PEOPLE, type PersonKey } from '../src/data';
import { LOCAL_DATABASE_URL } from '../src/env';
import { storedWeek } from '../src/metrics';
import { writeWorkspace, type SeedSummary } from '../src/seed';
import { SPEC_CLIENTS, SPEC_WEEKS, specExtractor } from '../src/spec';
import { METER_WORKSPACE, monthOnDay18, payByTheMonth, writeMeterDemo } from '../src/spec-billing-seed';
import { REPORT_WEEKS } from '../src/spec-report';
import { writeReportDemo } from '../src/spec-report-seed';
import {
  growthSizingWorkspace,
  specScheduledFor,
  writeGrowthSizing,
  writeSpecClient,
} from '../src/spec-seed';
import {
  ALTERNATIVES,
  DIRECTORY,
  LISTICLE,
  PRICING,
  REAL_ESTATE,
  THREAD,
  WHATSAPP,
} from '../src/spec-sources';
import { writeSourcesDemo } from '../src/spec-sources-seed';
import { computeSpecWeeks, SPEC_EXTRACTOR } from '../src/spec-store';
import { bandsApart, comparable } from './november';

/*
 * `pnpm seed:spec` against the local database (section 8 of steps 08, 11, 12, 13 and 15): section 5's
 * fixtures written into a Northlight workspace made as `pnpm seed` makes it, and into ones of their own,
 * stored as collected answers and computed by the workers' own functions. What replaces a fixture is tested
 * on steps 08, 11, 12 and 15's, and by CI, which runs the command twice. Everything runs in a transaction
 * that is rolled back. Needs Postgres only.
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

async function account(tx: Tx): Promise<string> {
  const id = randomUUID();
  await tx`insert into auth.users (id, email, aud, role)
           values (${id}, ${`spec-test.${id}@example.com`}, 'authenticated', 'authenticated')`;
  return id;
}

/** A Northlight workspace like the seed's, under its own name and a fresh Owner. */
async function northlight(tx: Tx): Promise<{ workspaceId: string; ownerId: string }> {
  const suffix = randomUUID().slice(0, 8);
  const ownerId = await account(tx);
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

/** The seeded people, under fresh accounts. */
async function seededPeople(tx: Tx): Promise<Record<PersonKey, string>> {
  const people = {} as Record<PersonKey, string>;
  for (const key of Object.keys(PEOPLE)) people[key as PersonKey] = await account(tx);
  return people;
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

  it('writes step 12’s source gaps and fix list, the same twice, without fetching a page', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await rolledBack(async (tx) => {
      const people = await seededPeople(tx);
      const first = await writeSourcesDemo(tx, people);
      expect(first).toMatchObject({ checks: 14 * 12, answers: 14 * 12 * 12, pages: 51, fixes: 7 });
      const { workspaceId, projectId, ...counts } = await writeSourcesDemo(tx, people);
      expect(first).toMatchObject(counts);
      const [left] = await tx<{ workspaces: number; tasks: number }[]>`
        select (select count(*)::int from public.workspaces where id = ${first.workspaceId}) as workspaces,
               (select count(*)::int from public.tasks
                where unique_key like ${`spec.${first.projectId}.%`}) as tasks`;
      expect(left).toEqual({ workspaces: 0, tasks: 0 });

      // The 30 days up to 5 December, which a worker leaves as they are when it counts again.
      const days = () => tx`
        select to_char(window_from, 'YYYY-MM-DD') as from, to_char(window_to, 'YYYY-MM-DD') as to, answers,
               previous_answers as before, other_brands as others
        from public.source_snapshots where project_id = ${projectId}`;
      const counted = [
        { from: '2026-11-06', to: '2026-12-06', answers: 576, before: 576, others: ['Ledgerly'] },
      ];
      expect([...(await days())]).toEqual(counted);
      await computeSources(tx, projectId, new Date('2027-02-01T09:00:00Z'));
      expect([...(await days())]).toEqual(counted);

      const sites = await tx<{ site: string; answers: number; naming: number }[]>`
        select site, answers, naming from public.cited_sites
        where project_id = ${projectId}
          and site in ('saasreviewhub.com', 'reddit.com', 'crmratings.in', 'startupstack.in')
        order by answers desc`;
      expect(sites.map(({ site, answers, naming }) => [site, answers, naming])).toEqual([
        ['saasreviewhub.com', 58, 0],
        ['reddit.com', 47, 0],
        ['crmratings.in', 36, 17],
        ['startupstack.in', 21, 21],
      ]);

      const pages = await tx<
        {
          url: string;
          answers: number;
          previous_answers: number | null;
          prompts: number;
          engines: number;
          score: number;
          verdict: PageVerdict | null;
          reason: string | null;
          named: unknown;
          snippet: string | null;
          gap: string | null;
          resolved: string | null;
          checked: string | null;
        }[]
      >`
        select url, answers, previous_answers, cardinality(prompt_ids) as prompts,
               cardinality(engines) as engines, score, verdict, reason, named, snippet,
               to_char(gap_since at time zone 'UTC', 'YYYY-MM-DD') as gap,
               to_char(resolved_at at time zone 'UTC', 'YYYY-MM-DD') as resolved,
               to_char(checked_at at time zone 'UTC', 'YYYY-MM-DD') as checked
        from public.source_pages where project_id = ${projectId}`;
      const page = (at: string) => pages.find((each) => each.url === `https://${at}`)!;
      const gap = (at: string) => {
        const { answers, prompts, engines, score, verdict, named, checked } = page(at);
        const names = readNamed(named).map((brand) => brand.name);
        return [answers, prompts, engines, score, verdict, names.join(', '), checked];
      };
      expect([LISTICLE, ALTERNATIVES, THREAD].map(gap)).toEqual([
        [9, 6, 3, 17, 'rivals_not_you', 'PipeLoop, Briskly, Salesmint, Ledgerly', '2026-12-01'],
        [6, 4, 2, 10, 'rivals_not_you', 'Briskly, Salesmint', '2026-12-01'],
        [5, 3, 2, 9, 'rivals_not_you', 'PipeLoop, Briskly', '2026-12-01'],
      ]);
      expect(pageCoverage(pages.map(({ verdict }) => verdict))).toMatchObject({
        numerator: 11,
        denominator: 48,
      });
      expect(
        pages
          .filter(({ verdict }) => verdict === 'not_checked')
          .map(({ reason }) => reason)
          .sort(),
      ).toEqual(['blocked', 'paywall', 'robots']);
      expect(page(DIRECTORY)).toMatchObject({
        verdict: 'names_you',
        gap: '2026-10-01',
        resolved: '2026-10-14',
        checked: '2026-10-14',
      });
      expect(
        [WHATSAPP, PRICING, REAL_ESTATE]
          .map(page)
          .map(({ answers, engines, previous_answers }) => [answers, engines, answers - previous_answers!]),
      ).toEqual([
        [64, 4, 22],
        [41, 3, 9],
        [6, 1, -3],
      ]);

      const fixes = await tx<
        {
          title: string;
          status: string;
          priority: string;
          due: string | null;
          questions: number;
          brief: unknown;
          evidence: unknown;
          won_supported: boolean;
        }[]
      >`
        select title, status, priority, to_char(due_on, 'YYYY-MM-DD') as due, brief, evidence, won_supported,
               (select count(*)::int from public.fix_targets t where t.fix_id = f.id) as questions
        from public.fixes f where project_id = ${projectId} order by created_at, title`;
      expect(
        fixes.map(({ title, status, questions, due }) => [title, status, questions, due]).sort(),
      ).toEqual(
        [
          ['Get listed on “PipeLoop alternatives”', 'in_progress', 4, '2026-12-20'],
          ['Publish a Corvana vs PipeLoop comparison page', 'todo', 4, '2027-01-10'],
          ['Add FAQ schema to the pricing page', 'done', 3, '2026-11-10'],
          ['Correct the old ₹499 price on the About page', 'won', 2, null],
          ['Get listed on “Startup Stack: CRM tools”', 'done', 6, '2026-10-15'],
          ['Get listed on “Top 10 CRM tools for Indian SMEs”', 'todo', 6, '2026-12-18'],
          // What the check of the client's site added by itself (F5-08).
          ['Refresh “A CRM for real estate agents”', 'todo', 1, null],
        ].sort(),
      );
      expect(fixes.filter(({ priority }) => priority === 'low').map(({ title }) => title)).toEqual([
        'Refresh “A CRM for real estate agents”',
      ]);
      for (const { brief } of fixes) expect(readFixBrief(brief)?.source).toBe('template');
      const supported = fixes.filter((fix) => fix.won_supported);
      expect(supported.map(({ title }) => title)).toEqual(['Get listed on “Startup Stack: CRM tools”']);
      const evidence = readFixEvidence(supported[0]!.evidence)!;
      expect(evidence).toMatchObject({
        before: { mentions: 17, runs: 288, weeks: 4 },
        after: { mentions: 49, runs: 288, weeks: 4 },
        verdict: 'real_change',
      });
      expect([evidence.z?.toFixed(2), evidence.z_eff?.toFixed(2)]).toEqual(['4.19', '2.82']);

      const checks = await tx<{ findings: unknown; pages: number }[]>`
        select findings, pages from public.site_checks where project_id = ${projectId}`;
      expect(checks.map((check) => check.pages)).toEqual([7]);
      const findings = readSiteFindings(checks[0]!.findings)!;
      expect(findings).toMatchObject({
        comparison: { state: 'missing' },
        faq: { state: 'present', markup: 'present' },
        facts: { state: 'not_checked' },
      });
      expect(findings.crawlers.map(({ token, status }) => `${token}: ${status}`)).toContain(
        'GPTBot: blocked',
      );
      expect(findings.crawlers.filter(({ status }) => status === 'allowed')).toHaveLength(8);
      expect(findings.freshness.map(({ state }) => state).sort()).toEqual([
        'fresh',
        'fresh',
        'fresh',
        'fresh',
        'fresh',
        'stale',
        'unknown',
      ]);

      // Nothing waits for a worker, nothing was spent, and nobody checks the invented sites from here on.
      const [after] = await tx`
        select (select status from public.projects where id = ${projectId}) as status,
               (select count(*)::int from public.source_requests
                where project_id = ${projectId} and state <> 'done') as requests,
               (select count(*)::int from public.usage_events where workspace_id = ${workspaceId}) as spent,
               (select count(*)::int from public.metric_requests
                where project_id = ${projectId} and started_at is null) as metrics`;
      expect(after).toEqual({ status: 'paused', requests: 0, spent: 0, metrics: 0 });
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('writes step 13’s November report, which a client then opens unchanged', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await rolledBack(async (tx) => {
      const people = await seededPeople(tx);
      const { workspaceId, projectId, reportId, ...counts } = await writeReportDemo(tx, people);
      expect(counts).toMatchObject({ checks: 28 * 11, answers: 28 * 11 * 12, fixes: 6 });

      // The worker's own report of what is stored, down to the sentences and the branding (section 5).
      const [made] = await tx<{ state: string; send_on: string; report: unknown; branding: unknown }[]>`
        select state, send_on::text as send_on, report, branding from public.client_reports
        where project_id = ${projectId}`;
      expect(made).toMatchObject({ state: 'held', send_on: '2026-12-01', branding: SAMPLE_BRANDING });
      const report = readClientReport(made!.report)!;
      expect(comparable(report)).toEqual(comparable(SAMPLE_MONTHLY));
      expect(bandsApart(report, SAMPLE_MONTHLY)).toBeLessThan(0.01);
      const opened = await tx`
        select 1 from public.answer_links where project_id = ${projectId} and id = any(${tx.array([...report.evidence])}::uuid[])`;
      expect(opened).toHaveLength(report.evidence.length);

      // Nothing waits for a worker but the report's approval, and nothing was spent.
      const [after] = await tx`
        select (select count(*)::int from public.usage_events where workspace_id = ${workspaceId}) as spent,
               (select count(*)::int from public.metric_requests
                where project_id = ${projectId} and started_at is null) as metrics,
               (select count(*)::int from public.report_deliveries where project_id = ${projectId}) as emails`;
      expect(after).toEqual({ spent: 0, metrics: 0, emails: 0 });

      // Approved, it goes to both readers and opens by its link, to anybody.
      const [link] = await tx<{ token: string }[]>`
        select token from public.client_links where report_id = ${reportId}`;
      const shared = async () => {
        await tx`select set_config('request.jwt.claims', '', true)`;
        const [row] = await tx<{ shared: { draft: boolean; report: unknown } | null }[]>`
          select public.shared_report(${link!.token}) as shared`;
        return row!.shared;
      };
      const asOwner = JSON.stringify({ sub: people[NORTHLIGHT.owner], role: 'authenticated' });
      expect(await shared()).toBeNull();
      await tx`select set_config('request.jwt.claims', ${asOwner}, true)`;
      await tx`select public.approve_report(${reportId})`;
      const emails = await tx`select 1 from public.report_deliveries where report_id = ${reportId}`;
      expect(emails).toHaveLength(2);
      expect(await shared()).toMatchObject({ draft: false, report });

      // What is checked and computed after it was sent changes nothing in it (F6-10).
      await tx`
        delete from public.metric_values
        where project_id = ${projectId} and week = ${REPORT_WEEKS.at(-1)!}::date`;
      await computeSpecWeeks(tx, projectId, REPORT_WEEKS.slice(0, 1), new Date('2026-12-24T09:00:00Z'));
      expect(await shared()).toMatchObject({ report });
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('pnpm seed:spec (step 15 sections 5 and 8)', () => {
  /** The meter as a member sees it, a line for each row: "Tracked prompts, 86 of 100: Stays at 86 · 14 left". */
  async function meter(tx: Tx, workspaceId: string, now: Date) {
    const [usage] = await tx<
      {
        kind: PlanKind;
        tracking: boolean;
        projects_limit: number;
        prompts_limit: number;
        daily_prompts_limit: number;
        audits_limit: number;
        projects_used: number;
        prompts_used: number;
        daily_prompts_used: number;
        audits_used: number;
        answers_used: number;
        period_start: Date;
        period_end: Date;
      }[]
    >`select * from public.plan_usage(${workspaceId})`;
    const u = usage!;
    const period = { start: u.period_start.toISOString(), end: u.period_end.toISOString() };
    const rows = meterRows(
      {
        planKind: u.kind,
        agency: true,
        period,
        limits: {
          projects: u.projects_limit,
          prompts: u.prompts_limit,
          daily_prompts: u.daily_prompts_limit,
          audits: u.audits_limit,
        },
        used: {
          projects: u.projects_used,
          prompts: u.prompts_used,
          daily_prompts: u.daily_prompts_used,
          audits: u.audits_used,
        },
        answers: u.answers_used,
      },
      now,
    );
    return {
      tracking: u.tracking,
      day: periodDay(period, now),
      tones: rows.map(({ tone }) => tone),
      rows: rows.map(
        ({ label, used, limit, pace, gate }) =>
          `${label}, ${used}${limit === null ? '' : ` of ${limit}`}: ${[pace, gate].filter(Boolean).join(' · ')}`,
      ),
    };
  }

  const databaseNow = async (tx: Tx) => (await tx<{ now: Date }[]>`select now() as now`)[0]!.now;

  it('writes an agency on day 18 whose meter reads as section 5 has it, and warns up to its limits', async () => {
    await rolledBack(async (tx) => {
      const people = await seededPeople(tx);
      const now = await databaseNow(tx);
      await writeMeterDemo(tx, people, now);
      // Run again, it takes the place of the first.
      const { workspaceId, days } = await writeMeterDemo(tx, people, now);
      const written = await tx`
        select 1 from public.workspaces w join public.members m on m.workspace_id = w.id and m.role = 'owner'
        where w.name = ${METER_WORKSPACE.name} and m.user_id = ${people[METER_WORKSPACE.owner]}`;
      expect(written).toHaveLength(1);

      // 7,300 in the sample's month of 30 days.
      const pace = { 28: '6,800', 29: '7,100', 30: '7,300', 31: '7,500' }[days];
      expect(await meter(tx, workspaceId, now)).toEqual({
        tracking: true,
        day: { day: 18, days },
        tones: ['warn', 'warn', 'ok', 'ok', 'ok'],
        rows: [
          'Client projects, 4 of 5: Stays at 4 · 1 left',
          'Tracked prompts, 86 of 100: Stays at 86 · 14 left',
          'Daily prompts, 0 of 0: Daily runs come with Agency Growth',
          'White-label audits, 7 of 10: Runs out around day 26',
          `Answers collected, 4380: About ${pace} at this pace`,
        ],
      });

      // At its limits it says what stops and what goes on, and tracking does go on (F8-08).
      const [project] = await tx<{ id: string }[]>`
        select id from public.projects where workspace_id = ${workspaceId} and market = 'UK'`;
      const prompts = (db: Tx, count: number) => db`
        insert into public.prompts (workspace_id, project_id, text, intent, language, country)
        select ${workspaceId}, ${project!.id}, 'one more question ' || gen_random_uuid(), 'discovery', 'en', 'UK'
        from generate_series(1, ${count}::int)`;
      await prompts(tx, 14);
      await tx`insert into public.projects (workspace_id, brand_name, market, language)
               values (${workspaceId}, 'Fifth client', 'IN', 'en')`;
      await tx`insert into public.usage_events (workspace_id, kind, source)
               select ${workspaceId}, 'audit', 'spec-test:' || gen_random_uuid() from generate_series(1, 3)`;
      const goesOn = 'Limit reached: tracking keeps running; new';
      const full = await meter(tx, workspaceId, now);
      expect(full).toMatchObject({ tracking: true, tones: ['full', 'full', 'ok', 'full', 'ok'] });
      expect(full.rows.slice(0, 4)).toEqual([
        `Client projects, 5 of 5: Stays at 5 · ${goesOn} ones wait for an upgrade or a free place`,
        `Tracked prompts, 100 of 100: Stays at 100 · ${goesOn} ones wait for an upgrade or a free place`,
        'Daily prompts, 0 of 0: Daily runs come with Agency Growth',
        `White-label audits, 10 of 10: All used · ${goesOn} audits wait for an upgrade or the next period`,
      ]);
      await expect(tx.savepoint((sp) => prompts(sp, 1))).rejects.toMatchObject({ hint: 'limit_prompts' });
    });
  });

  it('has the November report’s agency pay for its plan, to cancel it and take its data along', async () => {
    await rolledBack(async (tx) => {
      const people = await seededPeople(tx);
      const now = await databaseNow(tx);
      const { workspaceId, projectId } = await writeReportDemo(tx, people);
      const month = monthOnDay18(dayOf(now));
      await payByTheMonth(tx, workspaceId, month);
      const standing = async () =>
        (
          await tx`
            select status, plan_name, tracking, cancels_at from public.plan_usage(${workspaceId})`
        )[0]!;
      expect(await standing()).toMatchObject({
        status: 'active',
        plan_name: 'Agency Starter',
        cancels_at: null,
      });
      await tx`select public.cancel_subscription(${workspaceId}, 'Trying it out')`;
      // What is paid for goes on to its end.
      expect(await standing()).toMatchObject({
        status: 'active',
        tracking: true,
        cancels_at: month.end,
      });

      await tx`select public.request_data_export(${workspaceId})`;
      const files = new MemoryRawStore();
      const errors: unknown[] = [];
      const deps = {
        db: tx,
        files,
        now: () => new Date(now.getTime() + 60_000),
        product: { name: 'CiteQuotient' },
      };
      const quiet = { notify: () => undefined, log: { info: () => undefined, warn: () => undefined } };
      expect(await makeExports({ ...deps, ...quiet }, errors)).toBe(1);
      expect(errors).toEqual([]);
      const [{ id } = { id: '' }] = await tx<{ id: string }[]>`
        select id from public.data_exports where workspace_id = ${workspaceId} and state = 'ready'`;
      const { names, text } = await unzipped(
        (await files.getFile(dataExportObjectKey(workspaceId, id)))!.body,
      );
      expect(names).toEqual([
        'README.txt',
        'metrics/Corvana CRM.csv',
        'projects.csv',
        'prompts.csv',
        'fix-list.csv',
        'reports.csv',
      ]);
      // Eleven weeks of numbers, and not a line of the answers that they were counted from.
      const weeks = REPORT_WEEKS.filter((week) => text.includes(`\n${week},Non-branded,All engines,`));
      expect(weeks).toEqual(REPORT_WEEKS);
      const answers = await tx<{ markdown: string }[]>`
        select distinct a.markdown from public.answers a join public.answer_links l on l.answer_id = a.id
        where l.project_id = ${projectId}`;
      const lines = new Set(answers.flatMap(({ markdown }) => markdown.split('\n')));
      const long = [...lines].filter((line) => line.length > 40);
      expect(long.length).toBeGreaterThan(50);
      expect(long.filter((line) => text.includes(line))).toEqual([]);
    });
  });
});

/** The files in a ZIP file, as another program reads them: their names, and all their text. */
async function unzipped(zip: Uint8Array): Promise<{ names: string[]; text: string }> {
  const folder = await mkdtemp(path.join(tmpdir(), 'cq-spec-'));
  const unzip = async (...args: string[]) =>
    (await promisify(execFile)('unzip', args, { maxBuffer: 64_000_000 })).stdout;
  try {
    const file = path.join(folder, 'export.zip');
    await writeFile(file, zip);
    return { names: (await unzip('-Z1', file)).trimEnd().split('\n'), text: await unzip('-p', file) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
