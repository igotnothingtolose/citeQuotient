import {
  addDays,
  liveViewPath,
  metricRowOf,
  previousPeriod,
  TILE_METRICS,
  weeksOf,
  type AnswerStatus,
  type Engine,
  type ExtractionStatus,
  type FixStatus,
  type Language,
  type Market,
  type MetricName,
  type MetricRow,
  type ReportPeriod,
  type Sentiment,
  type StoredBrand,
  type StoredClaim,
  type StoredMetricValue,
  type StoredRun,
} from '@cq/core';
import type postgres from 'postgres';
import type { Db } from './db';
import { citationFrom, shareOut, type CitedItem, type Shared } from './sources';

/*
 * What a client report is made from (step 13; F6-03, F6-05, SP-34): the metric layer's stored rows that
 * the screens show, and for a month the answers themselves, which the report's own numbers count. Workers
 * and tools only, on the service connection (S03-01).
 */

/** One requested run of a check, with the link its answer opens by. */
export interface ReportRunRow extends StoredRun {
  /** Null when no answer came back. */
  readonly link_id: string | null;
  /** What it says of the client: read for the questions that name it alone, and empty for the others. */
  readonly claims: readonly StoredClaim[];
}

/** A closed check, under its question as it is asked now. */
export interface ReportCheckRow {
  readonly id: string;
  readonly prompt_id: string;
  readonly checked_on: string;
  readonly daily: boolean;
  readonly branded: boolean;
  readonly answers: readonly ReportRunRow[];
}

/** An action of the fix list, with its before and after as they were last measured. */
export interface ReportFixRow {
  readonly title: string;
  readonly status: FixStatus;
  /** The role it was given to, else the person's name: never an address. */
  readonly owner: string | null;
  readonly due_on: string | null;
  readonly done_at: string | null;
  readonly won_at: string | null;
  /** Its target questions that do not name the client (F2-04). */
  readonly questions: number;
  readonly evidence: unknown;
}

export interface ReportSource {
  readonly name: string;
  readonly market: Market;
  readonly rivals: readonly { readonly id: string; readonly name: string }[];
  /** Every version of every question, each with the words it is asked in now. */
  readonly questions: readonly {
    readonly id: string;
    readonly text: string;
    readonly language: Language;
  }[];
  readonly rows: readonly MetricRow[];
  /** The last day each week was asked on, by its Monday. */
  readonly checkedOn: ReadonlyMap<string, string>;
  readonly fixes: readonly ReportFixRow[];
  /** The path of the client's live view, when it has one. */
  readonly liveView: string | null;
  /** A week that has had all its checks, even if it is not over yet (`weekAllIn`). */
  readonly allIn: boolean;
  /** The period's closed checks and the ones before; both empty for a week, whose rows say it all. */
  readonly checks: readonly ReportCheckRow[];
  readonly before: readonly ReportCheckRow[];
}

/** What a chart marks: an engine's doing, or a change of what the headline counts (F2-12, F2-20). */
const MARKERS: readonly MetricName[] = [
  'model_two_labels',
  'model_label_changed',
  'branded_remarked',
  'brands_moved',
];

/**
 * Everything one report is made from, read as it stood at one moment, so that no check that closes
 * meanwhile is in one of its numbers and not in another. Null when the project is gone.
 */
export async function reportSource(
  db: Db,
  report: {
    readonly projectId: string;
    readonly clientId: string;
    readonly period: ReportPeriod;
    /** How many weeks its trend goes back; the period before lies within them. */
    readonly weeks: number;
  },
): Promise<ReportSource | null> {
  return atOneMoment(db, async (tx) => {
    const { projectId, clientId, period } = report;
    const [project] = await tx<{ brand_name: string; market: Market }[]>`
      select brand_name, market from public.projects where id = ${projectId}`;
    if (!project) return null;
    const before = previousPeriod(period);
    // The Monday its trend starts at.
    const first = weeksOf({ from: addDays(period.to, -7 * report.weeks), to: period.to })[0]!;
    const checks =
      period.kind === 'monthly'
        ? await reportChecks(tx, projectId, { from: before.from, to: period.to })
        : [];
    return {
      name: project.brand_name,
      market: project.market,
      rivals: await tx<{ id: string; name: string }[]>`
        select id, name from public.brands
        where project_id = ${projectId} and role = 'rival' and parent_brand_id is null
        order by name, id`,
      questions: await tx<{ id: string; text: string; language: Language }[]>`
        with recursive versions as (${currentVersions(tx, projectId)})
        select v.id, q.text, q.language
        from versions v join public.prompts q on q.id = v.head
        order by q.created_at, v.id`,
      rows: [
        ...(await weekRows(tx, projectId, clientId, { from: first, to: period.to })),
        ...(await latestCellsOf(tx, projectId, before, period)),
      ],
      checkedOn: await daysAsked(tx, projectId, { from: first, to: period.to }),
      fixes: await fixesOf(tx, projectId),
      liveView: await liveViewOf(tx, projectId),
      allIn: period.kind === 'weekly' && (await weekAllIn(tx, projectId, period)).allIn,
      checks: checks.filter((check) => check.checked_on >= period.from),
      before: checks.filter((check) => check.checked_on < period.from),
    };
  });
}

/** Reads in one transaction that sees one moment; inside a caller's own, as that one was begun. */
async function atOneMoment<T>(db: Db, work: (tx: Db) => Promise<T>): Promise<T> {
  const pool = db as Partial<postgres.Sql> & Partial<postgres.TransactionSql>;
  if (typeof pool.savepoint === 'function' || typeof pool.begin !== 'function') return work(db);
  return (await pool.begin('isolation level repeatable read read only', work)) as T;
}

/** The midnight (UTC) that starts a `YYYY-MM-DD` day. */
const startOf = (day: string): string => `${day}T00:00:00Z`;

/** Every version of a project's questions, with the one that is asked now as its `head`. */
const currentVersions = (db: Db, projectId: string) => db`
  select q.id, q.id as head, q.supersedes_id
  from public.prompts q
  where q.project_id = ${projectId} and q.superseded_at is null
  union all
  select q.id, v.head, q.supersedes_id
  from versions v join public.prompts q on q.id = v.supersedes_id`;

interface Days {
  readonly from: string;
  /** Up to, not including. */
  readonly to: string;
}

// The answers ---------------------------------------------------------------------------------------

/** A check as the query gives it: id, question, day, asked daily, named the client. */
type CheckTuple = [string, string, string, boolean, boolean];
/** A run: its check's number, link, engine, run, status, label, extraction, and claims when it has any. */
type RunTuple = [
  number,
  string | null,
  Engine,
  number,
  AnswerStatus | null,
  string | null,
  ExtractionStatus | null,
  StoredClaim[]?,
];
/** One brand in one answer: the run's number, its place, its tone, and its phrases when it has any. */
type NamedRun = [number, number, Sentiment | null, string[]?];

/**
 * A project's closed checks of these days with all their answers. A month of a large project is tens of
 * thousands of answers, and the database counts what is read from it, so each brand and each page leaves
 * it once, with the numbers of the runs it is in. Of somebody else's page only its kind and class come
 * along: a report counts those, and lists the client's own.
 */
export async function reportChecks(db: Db, projectId: string, { from, to }: Days): Promise<ReportCheckRow[]> {
  const [read] = await db<
    {
      checks: CheckTuple[];
      runs: RunTuple[];
      cited: Shared<CitedItem>[];
      named: [Pick<StoredBrand, 'brand_id' | 'name' | 'role'>, NamedRun[]][];
    }[]
  >`
    with recursive versions as (${currentVersions(db, projectId)}),
    asked as materialized (
      select row_number() over (order by c.scheduled_for, c.id)::int as n, c.id, v.head,
             to_char(c.scheduled_for at time zone 'UTC', 'YYYY-MM-DD') as checked_on,
             q.schedule = 'daily' as daily, c.is_branded
      from public.checks c
      join versions v on v.id = c.prompt_version_id
      join public.prompts q on q.id = c.prompt_version_id
      where c.project_id = ${projectId} and c.status <> 'open'
        and c.scheduled_for >= ${startOf(from)}::timestamptz and c.scheduled_for < ${startOf(to)}::timestamptz
    ), runs as materialized (
      select row_number() over (order by k.n, l.engine, l.run_index)::int as n, k.n as check_n,
             case when l.answer_id is not null then l.id end as link_id, l.engine, l.run_index,
             a.status, a.model_label, e.status as extraction, e.brands, e.citations,
             case when k.is_branded and jsonb_array_length(e.claims) > 0 then e.claims end as claims
      from asked k
      join public.answer_links l on l.check_id = k.id
      left join public.answers a on a.id = l.answer_id
      left join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
    ), cited as (
      select case
               when c.item->>'class' = 'own'
                 then jsonb_strip_nulls(c.item - '{position,source_url,by}'::text[])
               else jsonb_build_object('kind', c.item->'kind', 'class', c.item->'class')
             end as item,
             -- Not once for each answer: a citation rate counts answers, a citation share citations.
             jsonb_agg(r.n order by r.n) as runs
      from runs r cross join lateral jsonb_array_elements(r.citations) as c(item)
      group by 1
    ), named as (
      select jsonb_build_object('brand_id', b.item->'brand_id', 'name', b.item->'name', 'role', b.item->'role')
               as item,
             jsonb_agg(
               jsonb_build_array(r.n, b.item->'position', b.item->'sentiment')
                 || case
                      when b.item->>'role' <> 'unknown' and jsonb_array_length(b.item->'phrases') > 0
                        then jsonb_build_array(b.item->'phrases')
                      else '[]'
                    end
               order by r.n) as runs
      from runs r cross join lateral jsonb_array_elements(r.brands) as b(item)
      group by 1
    )
    select
      (select coalesce(jsonb_agg(jsonb_build_array(id, head, checked_on, daily, is_branded) order by n), '[]')
       from asked) as checks,
      (select coalesce(jsonb_agg(
                jsonb_build_array(check_n, link_id, engine, run_index, status, model_label, extraction)
                  || case when claims is null then '[]' else jsonb_build_array(claims) end order by n), '[]')
       from runs) as runs,
      (select coalesce(jsonb_agg(jsonb_build_array(item, runs) order by runs, item), '[]') from cited) as cited,
      (select coalesce(jsonb_agg(jsonb_build_array(item, runs) order by runs, item), '[]') from named) as named`;
  if (!read) return [];

  const citations = shareOut(read.runs.length, read.cited, citationFrom);
  const brands: StoredBrand[][] = read.runs.map(() => []);
  for (const [brand, inRuns] of read.named)
    for (const [run, position, sentiment, phrases = []] of inRuns)
      brands[run - 1]?.push({
        ...brand,
        position,
        sentiment,
        phrases,
        // Where it stands in the text: a report reads none of it.
        first_offset: 0,
        mention_count: 1,
        spans: [],
        found_by: 'alias',
      });

  const answers: ReportRunRow[][] = read.checks.map(() => []);
  for (const [index, run] of read.runs.entries()) {
    const [check, link_id, engine, at, status, model_label, extraction, claims = []] = run;
    answers[check - 1]?.push({
      link_id,
      prompt_id: read.checks[check - 1]![1],
      engine,
      run: at,
      status,
      model_label,
      extraction:
        extraction === null
          ? null
          : {
              status: extraction,
              brands: (brands[index] ?? []).sort((a, b) => a.position - b.position),
              citations: citations[index] ?? [],
            },
      claims,
    });
  }
  return read.checks.map(([id, prompt_id, checked_on, daily, branded], index) => ({
    id,
    prompt_id,
    checked_on,
    daily,
    branded,
    answers: answers[index] ?? [],
  }));
}

// The metric layer's rows ---------------------------------------------------------------------------

/** The headline's four metrics of these weeks, and what the chart marks. */
async function weekRows(
  db: Db,
  projectId: string,
  clientId: string,
  { from, to }: Days,
): Promise<MetricRow[]> {
  const rows = await db<{ row: StoredMetricValue }[]>`
    select to_jsonb(m) as row
    from public.metric_values m
    where m.project_id = ${projectId} and m.grain = 'week' and m.week >= ${from}::date and m.week < ${to}::date
      and (m.metric::text = any(${db.array([...MARKERS])}::text[])
        or (m.metric::text = any(${db.array([...TILE_METRICS])}::text[]) and m.brand_id = ${clientId}
            and m.engine is null and m.intent is null and m.language is null and m.model_label is null
            and not m.branded))
    order by m.week, m.id`;
  return rows.map(({ row }) => metricRowOf(row));
}

/**
 * The cells of each question's latest check in a period, and in the one before: what a report's wins and
 * losses compare (S13-04). Each question goes by its current version, so an edit does not break the row.
 */
async function latestCellsOf(db: Db, projectId: string, before: Days, period: Days): Promise<MetricRow[]> {
  const rows = await db<{ row: StoredMetricValue; head: string }[]>`
    with recursive versions as (${currentVersions(db, projectId)}),
    cells as (
      select v.head, m.check_id, m.checked_on, m.checked_on >= ${period.from}::date as in_period
      from public.metric_values m join versions v on v.id = m.prompt_version_id
      where m.project_id = ${projectId} and m.grain = 'prompt' and m.metric = 'cell' and not m.branded
        and m.week >= ${weeksOf(before)[0]!}::date
        and m.checked_on >= ${before.from}::date and m.checked_on < ${period.to}::date
    ), latest as (
      select distinct on (head, in_period) head, check_id
      from cells
      order by head, in_period, checked_on desc, check_id desc
    )
    select to_jsonb(m) as row, l.head
    from latest l join public.metric_values m on m.check_id = l.check_id
    where m.grain = 'prompt' and m.metric = 'cell'
    order by m.id`;
  return rows.map(({ row, head }) => metricRowOf({ ...row, prompt_version_id: head }));
}

/** The last day the headline's questions were asked on in each week. */
async function daysAsked(db: Db, projectId: string, { from, to }: Days): Promise<Map<string, string>> {
  const rows = await db<{ week: string; day: string }[]>`
    select to_char(date_trunc('week', c.scheduled_for at time zone 'UTC'), 'YYYY-MM-DD') as week,
           to_char(max(c.scheduled_for at time zone 'UTC'), 'YYYY-MM-DD') as day
    from public.checks c
    where c.project_id = ${projectId} and c.status <> 'open' and not c.is_branded
      and c.scheduled_for >= ${startOf(from)}::timestamptz and c.scheduled_for < ${startOf(to)}::timestamptz
    group by 1`;
  return new Map(rows.map(({ week, day }) => [week, day]));
}

/**
 * Whether a week's checks are all in before it is over: some are, none is open, and no question still has
 * its turn to come. One that is asked every day always has, until Sunday; so has one that shares its
 * answers with another project whose turn is later in the week (F2-07).
 */
export async function weekAllIn(
  db: Db,
  projectId: string,
  { from, to }: Days,
): Promise<{ readonly allIn: boolean; readonly lastIn: Date | null }> {
  const [row] = await db<{ some_in: boolean; still_open: boolean; to_come: boolean; last_in: Date | null }[]>`
    with recursive versions as (${currentVersions(db, projectId)}),
    asked as (
      select c.status, c.closed_at, v.head
      from public.checks c left join versions v on v.id = c.prompt_version_id
      where c.project_id = ${projectId}
        and c.scheduled_for >= ${startOf(from)}::timestamptz and c.scheduled_for < ${startOf(to)}::timestamptz
    )
    select
      exists (select 1 from asked where status <> 'open') as some_in,
      exists (select 1 from asked where status = 'open') as still_open,
      exists (
        select 1 from public.prompts q
        where q.project_id = ${projectId} and q.superseded_at is null and q.status = 'active'
          and (q.schedule = 'daily'
            -- One that was added this week may have come too late for its turn.
            or (exists (select 1 from versions v join public.prompts o on o.id = v.id
                        where v.head = q.id and o.created_at < ${startOf(from)}::timestamptz)
              and not exists (select 1 from asked where asked.head = q.id)))) as to_come,
      (select max(closed_at) from asked) as last_in`;
  return {
    allIn: row !== undefined && row.some_in && !row.still_open && !row.to_come,
    lastIn: row?.last_in ?? null,
  };
}

// The rest --------------------------------------------------------------------------------------------

async function fixesOf(db: Db, projectId: string): Promise<ReportFixRow[]> {
  const rows = await db<
    (Omit<ReportFixRow, 'done_at' | 'won_at'> & { done_at: Date | null; won_at: Date | null })[]
  >`
    select f.title, f.status, f.due_on::text as due_on, f.done_at, f.won_at, f.evidence,
      coalesce(nullif(btrim(f.owner_role), ''),
               nullif(btrim(coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name')), ''))
        as owner,
      (select count(*)::int from public.fix_targets t join public.prompts q on q.id = t.prompt_id
       where t.fix_id = f.id and not q.is_branded) as questions
    from public.fixes f left join auth.users u on u.id = f.owner_id
    where f.project_id = ${projectId}
    order by f.created_at, f.id`;
  return rows.map((row) => ({
    ...row,
    done_at: row.done_at?.toISOString() ?? null,
    won_at: row.won_at?.toISOString() ?? null,
  }));
}

async function liveViewOf(db: Db, projectId: string): Promise<string | null> {
  const [link] = await db<{ agency_path: string; token: string }[]>`
    select agency_path, token from public.client_links
    where project_id = ${projectId} and kind = 'view' and revoked_at is null`;
  return link ? liveViewPath(link.agency_path, link.token) : null;
}
