import { dayOf } from '@cq/billing';
import { weeklySlotOf } from '@cq/core';
import { projectForExtraction, saveLearnedSites } from '@cq/db/pipeline';
import type postgres from 'postgres';
import {
  NORTHLIGHT,
  PEOPLE,
  type PersonKey,
  type ProjectSpec,
  type PromptSpec,
  type WorkspaceSpec,
} from './data';
import { emptySummary, writeWorkspace, type SeedSummary } from './seed';
import {
  SPEC_CLIENTS,
  SPEC_LEARNED_SITES,
  SPEC_WEEKS,
  specChecks,
  specExtractor,
  type SpecClient,
} from './spec';
import { monthOnDay18, payByTheMonth, writeMeterDemo, type MeterDemoSummary } from './spec-billing-seed';
import { writeReportDemo, type ReportDemoSummary } from './spec-report-seed';
import { writeSourcesDemo, type SourcesDemoSummary } from './spec-sources-seed';
import {
  SPEC_EXTRACTOR,
  clearSpecWeeks,
  computeSpecWeeks,
  fixtureProject,
  storeSpecChecks,
  type Tx,
} from './spec-store';

/*
 * `pnpm seed:spec` (step 08 section 8, instruction 1; step 11 section 8, instruction 1): writes
 * section 5's fixtures into the workspaces `pnpm seed` made, then computes their weeks with the
 * metric layer, as the metrics job does. A change to a project's brands or ignore list recomputes
 * them (F4-07), like collected answers. Step 12's, step 13's and step 15's have a workspace of their own
 * (`spec-sources-seed.ts`, `spec-report-seed.ts`, `spec-billing-seed.ts`). Local only.
 */

const HOUR_MS = 3_600_000;

/** The workspace that holds the fixtures: its name and its Owner, as `pnpm seed` writes them. */
export interface SpecWorkspace {
  readonly name: string;
  readonly ownerEmail: string;
}

export const NORTHLIGHT_WORKSPACE: SpecWorkspace = {
  name: NORTHLIGHT.name,
  ownerEmail: PEOPLE[NORTHLIGHT.owner].email,
};

export interface SpecClientSummary {
  readonly project: string;
  readonly projectId: string;
  readonly checks: number;
  readonly answers: number;
  readonly metricRows: number;
}

/** When a check of this week runs: its project's slot (F2-06), so the fixture looks like tracking. */
export function specScheduledFor(projectId: string, week: string): Date {
  return new Date(Date.parse(`${week}T00:00:00Z`) + weeklySlotOf(projectId) * HOUR_MS);
}

async function workspaceId(tx: Tx, workspace: SpecWorkspace): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    select w.id
    from public.workspaces w
    join public.members m on m.workspace_id = w.id and m.role = 'owner'
    join auth.users u on u.id = m.user_id
    where w.name = ${workspace.name} and lower(u.email) = ${workspace.ownerEmail.toLowerCase()}
    order by w.created_at desc
    limit 1`;
  if (!row)
    throw new Error(
      `No "${workspace.name}" workspace owned by ${workspace.ownerEmail}: run pnpm seed first.`,
    );
  return row.id;
}

/** Writes one client's fixture and computes its two weeks; returns what was written. */
export async function writeSpecClient(
  tx: Tx,
  workspace: string,
  client: SpecClient,
  now: Date,
): Promise<SpecClientSummary> {
  const spec: ProjectSpec =
    NORTHLIGHT.projects.find((project) => project.brandName === client.project) ??
    ((): never => {
      throw new Error(`No ${client.project} in the seed`);
    })();
  const project = await fixtureProject(tx, workspace, spec);
  await clearSpecWeeks(tx, project.id, SPEC_WEEKS);
  // The names its agency took off the queue, then the extractor the workers would build from all this.
  if (client.setAside)
    await tx`
      insert into public.ignored_names (workspace_id, project_id, name, reason)
      select ${workspace}, ${project.id}, name, 'not_tracked'
      from unnest(${tx.array([...client.setAside])}::text[]) as name
      on conflict do nothing`;
  await saveLearnedSites(tx, SPEC_LEARNED_SITES, SPEC_EXTRACTOR, now);
  const known = await projectForExtraction(tx, project.id);
  if (!known) throw new Error(`${client.project}: the project cannot be read`);
  const checks = specChecks(client, spec, project.brands, specExtractor(known));
  const stored = await storeSpecChecks(tx, project, checks, (week) => specScheduledFor(project.id, week));
  return {
    project: client.project,
    projectId: project.id,
    ...stored,
    metricRows: await computeSpecWeeks(tx, project.id, SPEC_WEEKS, now),
  };
}

// The Growth-sized project for the cost check (section 7) --------------------------------------------

const SEGMENTS = [
  'small businesses',
  'freelancers',
  'retail shops',
  'restaurants',
  'clinics',
  'startups',
  'manufacturers',
  'exporters',
  'CA firms',
  'schools',
  'NGOs',
  'online sellers',
  'wholesalers',
  'pharmacies',
  'logistics firms',
  'real estate agents',
  'salons',
  'gyms',
  'architects',
  'consultants',
  'travel agencies',
  'hotels',
  'coaching centres',
  'kirana stores',
  'garment makers',
  'IT services firms',
  'event planners',
  'dairy farms',
  'printing presses',
  'car dealers',
] as const;

const PATTERNS: readonly (readonly [(segment: string) => string, PromptSpec['intent']])[] = [
  [(segment) => `best accounting software for ${segment} in India`, 'discovery'],
  [(segment) => `GST billing app for ${segment}`, 'problem'],
  [(segment) => `cheapest invoicing tool for ${segment}`, 'price'],
  [(segment) => `how do ${segment} track their expenses`, 'problem'],
  [(segment) => `accounting software with Tally import for ${segment}`, 'problem'],
  [(segment) => `which payroll tool suits ${segment}`, 'comparison'],
  [(segment) => `inventory and billing software for ${segment}`, 'discovery'],
  [(segment) => `simple bookkeeping app for ${segment}`, 'discovery'],
  [(segment) => `cloud accounting with bank sync for ${segment}`, 'comparison'],
  [(segment) => `tax filing software for ${segment} under ₹500 a month`, 'price'],
];

/**
 * A Growth agency with one Growth-sized project: 300 prompts, 30 of them daily (step 08 section 7's
 * cost check, which the internal console's planned volume shows). Fictional, like the rest.
 */
export function growthSizingWorkspace(): WorkspaceSpec {
  const prompts = PATTERNS.flatMap(([text, intent], pattern) =>
    SEGMENTS.map((segment): PromptSpec => ({
      text: text(segment),
      intent,
      language: 'en',
      schedule: pattern === 0 ? 'daily' : 'weekly',
    })),
  );
  return {
    type: 'agency',
    name: 'Fernhill Growth Partners',
    billingCountry: 'IN',
    plan: 'growth',
    owner: 'priya',
    members: [],
    pendingInvites: [],
    projects: [
      {
        brandName: 'Ledgerline',
        market: 'IN',
        language: 'en',
        domains: ['ledgerline.in'],
        client: { name: 'Ledgerline', aliases: ['Ledgerline'] },
        rivals: [
          { name: 'Bookwise', aliases: ['Bookwise'], domains: ['bookwise.in'] },
          { name: 'Taxly', aliases: ['Taxly'], domains: ['taxly.app'] },
        ],
        facts: [],
        prompts,
        source: 'user',
      },
    ],
  };
}

/** Replaces the Growth sizing workspace: deleted with everything in it, then written again. */
export async function writeGrowthSizing(tx: Tx, ownerId: string): Promise<SeedSummary> {
  const spec = growthSizingWorkspace();
  await tx`
    delete from public.workspaces
    where name = ${spec.name}
      and id in (select workspace_id from public.members where role = 'owner' and user_id = ${ownerId})`;
  const summary = emptySummary();
  const people = Object.fromEntries(Object.keys(PEOPLE).map((key) => [key, ownerId])) as Parameters<
    typeof writeWorkspace
  >[1];
  await writeWorkspace(tx, people, spec, summary);
  return summary;
}

/** The accounts of the seeded people. */
async function seededPeople(tx: Tx): Promise<Record<PersonKey, string>> {
  const emails = Object.values(PEOPLE).map((person) => person.email.toLowerCase());
  const rows = await tx<{ id: string; email: string }[]>`
    select id, lower(email) as email from auth.users where lower(email) = any(${tx.array(emails)}::text[])`;
  const ids = new Map(rows.map((row) => [row.email, row.id]));
  const found = Object.entries(PEOPLE).map(([key, { email }]) => {
    const id = ids.get(email.toLowerCase());
    if (!id) throw new Error(`No ${email} account: run pnpm seed first.`);
    return [key, id] as const;
  });
  return Object.fromEntries(found) as Record<PersonKey, string>;
}

export interface SpecSeedSummary {
  readonly clients: readonly SpecClientSummary[];
  readonly growth: SeedSummary;
  readonly sources: SourcesDemoSummary;
  readonly report: ReportDemoSummary;
  readonly meter: MeterDemoSummary;
}

/** `pnpm seed:spec`: every fixture in one transaction. */
export async function writeSpecSeed(sql: postgres.Sql, now: Date): Promise<SpecSeedSummary> {
  return sql.begin(async (tx) => {
    const workspace = await workspaceId(tx, NORTHLIGHT_WORKSPACE);
    const clients: SpecClientSummary[] = [];
    for (const client of SPEC_CLIENTS) clients.push(await writeSpecClient(tx, workspace, client, now));
    const people = await seededPeople(tx);
    const growth = await writeGrowthSizing(tx, people[NORTHLIGHT.owner]);
    const sources = await writeSourcesDemo(tx, people);
    const report = await writeReportDemo(tx, people);
    // Paid for, so that its Owner can cancel it and download what is in it (step 15 section 8).
    await payByTheMonth(tx, report.workspaceId, monthOnDay18(dayOf(now)));
    const meter = await writeMeterDemo(tx, people, now);
    return { clients, growth, sources, report, meter };
  });
}
