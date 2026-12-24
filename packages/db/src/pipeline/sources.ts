import {
  DEFAULT_NOISE,
  SOURCE_DAYS,
  basisOf,
  beforeAfterWindows,
  brandMentions,
  citationSite,
  citationsByPrompt,
  citedPages,
  citedSites,
  cutText,
  fixEvidence,
  isThirdParty,
  isValid,
  lostPrompts,
  metricAnswerOf,
  metricRowOf,
  ownCitedPages,
  pageScore,
  sourceWindows,
  storedCellOf,
  suggestsWon,
  weekKey,
  type AnswerStatus,
  type CitationClass,
  type CitationKind,
  type CitedPage,
  type Citing,
  type DayWindow,
  type Engine,
  type ExtractionStatus,
  type FixTarget,
  type MetricBasis,
  type NoiseParams,
  type SourceSubtype,
  type StoredBrand,
  type StoredCell,
  type StoredCitation,
  type StoredMetricValue,
  type StoredRun,
  type Verdict,
} from '@cq/core';
import { atomic, HOUR_MS, iso, json, type Db } from './db';
import { metricProject, type MetricProject } from './metrics';
import { PAGE_TITLE_CHARS } from './pages';

/*
 * What a project's answers cite, counted for step 12's screens (F5-01 to F5-03, F5-06), and the
 * before and after of its fixes (F5-11, F5-12): one read of the answers, the metric layer over it, and
 * the rows the screens show. Workers and tools only, on the service connection (S03-01).
 */

/** The midnight (UTC) that starts a `YYYY-MM-DD` day. */
const startOf = (day: string): string => `${day}T00:00:00Z`;

// Reading the answers ------------------------------------------------------------------------------

/** One requested run of a question, with the link the screens open behind a count (F2-17). */
export interface SourceRun extends StoredRun {
  readonly link_id: string;
  /** When its check was scheduled for. */
  readonly at: Date;
  /** The version of the question it answers; `prompt_id` is that question as it is asked now. */
  readonly version: string;
}

export interface SourceRunsQuery {
  readonly from: Date;
  /** Up to, not including. */
  readonly to: Date;
  /** Only these questions, by their current versions; every question without. */
  readonly prompts?: readonly string[];
  readonly citations: 'all' | 'own' | 'none';
  /** Every brand the answers name, one of them, or none. */
  readonly brands: 'all' | 'none' | { readonly id: string };
}

/** A run as the query gives it: link, question, version, engine, run, time (ms), status, label, extraction. */
type RunTuple = [
  string,
  string,
  string,
  Engine,
  number,
  number,
  AnswerStatus | null,
  string | null,
  ExtractionStatus | null,
];
/** Something the answers have in common, with the runs that have it, numbered from 1. */
export type Shared<T> = [T, number[]];
export type CitedItem = Partial<StoredCitation> & Pick<StoredCitation, 'kind' | 'class'>;
interface NamedItem {
  readonly brand_id: string | null;
  readonly name: string;
  readonly role: StoredBrand['role'];
}

/**
 * The runs of a project's closed checks scheduled in these days, without the branded ones (F2-04),
 * each question under its current version. A page cited by forty answers leaves the database once, with
 * the forty runs' numbers: about a tenth of the answers' own JSON, which matters on a hosted database
 * that counts what is read from it. Of a brand only who it is comes along, and of a citation where it
 * leads: the rest of `StoredBrand` holds neutral values that nothing here reads.
 */
export async function sourceRuns(
  db: Db,
  projectId: string,
  { from, to, prompts, citations, brands }: SourceRunsQuery,
): Promise<SourceRun[]> {
  const nothing = db`select null::jsonb as item, null::jsonb as runs where false`;
  const cited =
    citations === 'none'
      ? nothing
      : db`
        select jsonb_strip_nulls(c.item - '{position,source_url,by}'::text[]) as item,
               jsonb_agg(distinct r.n) as runs
        from runs r cross join lateral jsonb_array_elements(r.citations) as c(item)
        where ${citations}::text = 'all' or c.item->>'class' = 'own'
        group by 1`;
  const named =
    brands === 'none'
      ? nothing
      : db`
        select jsonb_build_object('brand_id', b.item->'brand_id', 'name', b.item->'name', 'role', b.item->'role')
                 as item,
               jsonb_agg(distinct r.n) as runs
        from runs r cross join lateral jsonb_array_elements(r.brands) as b(item)
        where ${brands === 'all'} or b.item->>'brand_id' = ${brands === 'all' ? null : brands.id}
        group by 1`;
  const [read] = await db<{ runs: RunTuple[]; cited: Shared<CitedItem>[]; named: Shared<NamedItem>[] }[]>`
    with recursive versions as (
      select q.id, q.id as head, q.supersedes_id
      from public.prompts q
      where q.project_id = ${projectId} and q.superseded_at is null
        and ${prompts ? db`q.id = any(${db.array([...prompts])}::uuid[])` : db`true`}
      union all
      select q.id, v.head, q.supersedes_id
      from versions v join public.prompts q on q.id = v.supersedes_id
    ), runs as materialized (
      select row_number() over (order by c.scheduled_for, l.check_id, l.engine, l.run_index)::int as n,
             l.id as link_id, v.head, v.id as version, l.engine, l.run_index, c.scheduled_for,
             a.status, a.model_label, e.status as extraction, e.brands, e.citations
      from public.checks c
      join versions v on v.id = c.prompt_version_id
      join public.answer_links l on l.check_id = c.id
      left join public.answers a on a.id = l.answer_id
      left join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
      where c.project_id = ${projectId} and c.status <> 'open' and not c.is_branded
        and c.scheduled_for >= ${iso(from)}::timestamptz and c.scheduled_for < ${iso(to)}::timestamptz
    ), cited as (${cited}), named as (${named})
    select
      (select coalesce(jsonb_agg(jsonb_build_array(
                link_id, head, version, engine, run_index, (extract(epoch from scheduled_for) * 1000)::bigint,
                status, model_label, extraction) order by n), '[]') from runs) as runs,
      (select coalesce(jsonb_agg(jsonb_build_array(item, runs) order by runs, item), '[]') from cited) as cited,
      (select coalesce(jsonb_agg(jsonb_build_array(item, runs) order by runs, item), '[]') from named) as named`;
  if (!read) return [];
  const citationsOf = shareOut(read.runs.length, read.cited, citationFrom);
  const brandsOf = shareOut(read.runs.length, read.named, brandFrom);
  return read.runs.map(
    ([link_id, prompt_id, version, engine, run, at, status, model_label, extraction], index) => ({
      link_id,
      prompt_id,
      version,
      engine,
      run,
      at: new Date(at),
      status,
      model_label,
      extraction:
        extraction === null
          ? null
          : { status: extraction, brands: brandsOf[index] ?? [], citations: citationsOf[index] ?? [] },
    }),
  );
}

/** Gives each run what it shares with others. */
export function shareOut<T, R>(count: number, shared: readonly Shared<T>[], read: (item: T) => R): R[][] {
  const out: R[][] = Array.from({ length: count }, () => []);
  for (const [item, runs] of shared) {
    const value = read(item);
    for (const run of runs) out[run - 1]?.push(value);
  }
  return out;
}

export const citationFrom = (item: CitedItem): StoredCitation => ({
  title: null,
  url: null,
  host: null,
  site: null,
  brand_id: null,
  subtype: null,
  review_brand_ids: null,
  ...item,
  position: 1,
  source_url: null,
  by: 'default',
});

const brandFrom = ({ brand_id, name, role }: NamedItem): StoredBrand => ({
  position: 1,
  brand_id,
  name,
  role,
  first_offset: 0,
  mention_count: 1,
  spans: [],
  sentiment: null,
  phrases: [],
  found_by: 'alias',
});

/**
 * The stored cells of each question's latest check since a day, each question under its current
 * version: what the Competitors page counts, and what says which questions a rival wins (F5-06).
 */
export async function latestPromptCells(db: Db, projectId: string, since: Date): Promise<StoredCell[]> {
  const rows = await db<{ row: StoredMetricValue; head: string }[]>`
    with recursive versions as (
      select id, id as head, supersedes_id from public.prompts
      where project_id = ${projectId} and superseded_at is null
      union all
      select q.id, v.head, q.supersedes_id
      from versions v join public.prompts q on q.id = v.supersedes_id
    ), latest as (
      select distinct on (v.head) v.head, m.check_id
      from public.metric_values m join versions v on v.id = m.prompt_version_id
      where m.project_id = ${projectId} and m.grain = 'prompt' and m.metric = 'cell' and not m.branded
        and m.week >= ${weekKey(since)}::date
      order by v.head, m.checked_on desc, m.check_id desc
    )
    select to_jsonb(m) as row, l.head
    from latest l join public.metric_values m on m.check_id = l.check_id
    where m.grain = 'prompt' and m.metric = 'cell'`;
  return rows.flatMap(
    ({ row, head }) => storedCellOf(metricRowOf({ ...row, prompt_version_id: head })) ?? [],
  );
}

// Counting them ------------------------------------------------------------------------------------

/** A project is counted again at most this often, however many answers come in (they come for hours). */
export const SOURCES_REST_MS = 3 * HOUR_MS;

/** Brands nobody tracks, to recognise on a page beside the rivals (F5-05): named in 2 answers, 30 at most. */
const OTHER_BRANDS = 30;
const OTHER_BRAND_ANSWERS = 2;

/** An address longer than this has no place in an index; no page anybody lists brands on has one. */
const KEY_BYTES = 2_000;
const fits = (key: string): boolean => Buffer.byteLength(key) <= KEY_BYTES;

/** Whether project `p` is still checked: not paused, in a workspace whose plan tracks (F8-08). */
export const isTracked = (db: Db) =>
  db`(p.status = 'active' and private.plan_allows_tracking(p.workspace_id))`;

export interface DueSources {
  readonly projectId: string;
  readonly workspaceId: string;
  /** Still checked: only then does the schedule read pages for it. */
  readonly tracked: boolean;
}

/**
 * The projects whose counts may have changed: never counted since their first check closed; or, not
 * within the last three hours, new metrics, an edited question, or, while they are tracked, a page to
 * read again or a check that has left one of the two windows. A project waits while its metrics are
 * being computed, because they say which questions a rival wins.
 */
export async function sourcesDue(db: Db, now: Date, limit: number): Promise<DueSources[]> {
  const { current } = sourceWindows(now);
  const rows = await db<{ project_id: string; workspace_id: string; tracked: boolean }[]>`
    select p.id as project_id, p.workspace_id, t.tracked
    from public.projects p
    join public.workspaces w on w.id = p.workspace_id and w.status = 'active'
    cross join lateral (select ${isTracked(db)} as tracked) t
    left join public.source_snapshots s on s.project_id = p.id
    where p.kind = 'tracking' and p.status <> 'archived'
      and exists (select 1 from public.brands b
                  where b.project_id = p.id and b.role = 'client' and b.parent_brand_id is null)
      and not exists (select 1 from public.metric_requests r
                      where r.project_id = p.id and r.finished_at is null)
      and case
        when s.project_id is null then
          exists (select 1 from public.checks c where c.project_id = p.id and c.status <> 'open')
        when s.computed_at > ${iso(new Date(now.getTime() - SOURCES_REST_MS))}::timestamptz then false
        else
          exists (select 1 from public.metric_requests r
                  where r.project_id = p.id and r.finished_at > s.computed_at)
          or exists (select 1 from public.prompts q
                     where q.project_id = p.id and q.superseded_at > s.computed_at)
          or (t.tracked and (
                exists (select 1 from public.source_pages g
                        where g.project_id = p.id and g.recheck_at <= ${iso(now)}::timestamptz and g.answers > 0
                          and g.names_us_at is null)
                or exists (
                     select 1 from public.checks c
                     where c.project_id = p.id and c.status <> 'open' and (
                       (c.scheduled_for >= s.window_from::timestamp at time zone 'UTC'
                        and c.scheduled_for < ${startOf(current.from)}::timestamptz)
                       or (c.scheduled_for >= (s.window_from - ${SOURCE_DAYS}::int)::timestamp at time zone 'UTC'
                           and c.scheduled_for < (${current.from}::date - ${SOURCE_DAYS}::int)::timestamp at time zone 'UTC')))))
      end
    order by s.computed_at nulls first, p.id
    limit ${limit}`;
  return rows.map((row) => ({
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    tracked: row.tracked,
  }));
}

/**
 * The 30 days a project's sources are counted over, and the 30 before them. They end today while it is
 * tracked. Paused, or once its plan has ended, it gets no new answers, so they end where its last count
 * or its last check was, and what its agency works from stays as it was (S12-43).
 */
export async function projectSourceWindows(
  db: Db,
  projectId: string,
  now: Date,
): Promise<ReturnType<typeof sourceWindows>> {
  const [row] = await db<{ day: string | null }[]>`
    select to_char(greatest(
             (select s.window_to - 1 from public.source_snapshots s where s.project_id = p.id),
             (select (max(c.scheduled_for) at time zone 'UTC')::date from public.checks c
              where c.project_id = p.id and c.status <> 'open')), 'YYYY-MM-DD') as day
    from public.projects p
    where p.id = ${projectId} and not ${isTracked(db)}`;
  const day = row?.day ? new Date(startOf(row.day)) : now;
  return sourceWindows(day < now ? day : now);
}

interface SiteRow {
  readonly site: string;
  readonly kind: CitationKind;
  readonly class: CitationClass;
  readonly subtype: SourceSubtype | null;
  readonly brand_id: string | null;
  readonly review_brand_ids: readonly string[];
  readonly answers: number;
  readonly naming: number;
  readonly prompt_ids: readonly string[];
  readonly engines: readonly Engine[];
  readonly link_ids: readonly string[];
}

interface PageRow {
  readonly page_key: string;
  readonly url: string;
  readonly title: string | null;
  readonly host: string | null;
  readonly site: string;
  readonly class: CitationClass;
  readonly subtype: SourceSubtype | null;
  readonly answers: number;
  readonly previous_answers: number | null;
  readonly change_verdict: Verdict | null;
  readonly score: number;
  readonly prompt_ids: readonly string[];
  readonly engines: readonly Engine[];
  readonly link_ids: readonly string[];
}

export interface ComputedSources {
  /** Answers of the last 30 days that count. */
  readonly answers: number;
  readonly sites: number;
  readonly pages: number;
}

/**
 * Counts what a project's answers of the last 30 days cite, with the metric layer, and stores it
 * (sections 4.1 and 4.3): every site with how often its answers name the client, the pages of others
 * with their priority, and the client's own pages with the 30 days before. A project that is not
 * tracked any more keeps the days of its last count. `keyOf` says when two addresses are one page;
 * `noise` is what the verdicts on the own pages' changes are tested with. Null for a project without a
 * client brand.
 */
export async function computeSources(
  db: Db,
  projectId: string,
  now: Date,
  keyOf: (url: string) => string = (url) => url,
  noise: NoiseParams = DEFAULT_NOISE,
): Promise<ComputedSources | null> {
  const project = await metricProject(db, projectId);
  if (!project || project.clientBrandId === null) return null;
  const client = project.clientBrandId;
  const { current, previous } = await projectSourceWindows(db, projectId, now);
  const daysOf = ({ from, to }: DayWindow) => ({ from: new Date(startOf(from)), to: new Date(startOf(to)) });
  const runs = await sourceRuns(db, projectId, { ...daysOf(current), citations: 'all', brands: 'all' });
  const before = await sourceRuns(db, projectId, { ...daysOf(previous), citations: 'own', brands: 'none' });
  const lost = lostPrompts(await latestPromptCells(db, projectId, daysOf(current).from), client);

  const answers = runs.map((run) => ({ ...metricAnswerOf(run), link_id: run.link_id }));
  const links = (citing: readonly { readonly link_id: string }[]) => citing.map(({ link_id }) => link_id);
  const doubts = profilesInDoubt(runs);
  const sites: SiteRow[] = citedSites(answers, client).map((site) => ({
    site: site.site,
    kind: site.kind,
    class: site.class,
    subtype: site.subtype,
    brand_id: site.brand_id,
    review_brand_ids: [...(doubts.get(site.site) ?? [])],
    answers: site.answers,
    naming: site.naming,
    prompt_ids: site.prompts,
    engines: site.engines,
    link_ids: links(site.citing),
  }));
  const rowOf = (page: CitedPage & Citing<SourceRun>) => ({
    page_key: page.key,
    url: page.url,
    title: page.title === null ? null : cutText(page.title, PAGE_TITLE_CHARS),
    host: page.host,
    site: page.site,
    class: page.class,
    subtype: page.subtype,
    answers: page.answers,
    prompt_ids: page.prompts,
    engines: page.engines,
    link_ids: links(page.citing),
  });
  const pages: PageRow[] = [
    ...citedPages(runs, keyOf)
      .filter((page) => isThirdParty(page.class))
      .map((page) => ({
        ...rowOf(page),
        previous_answers: null,
        change_verdict: null,
        score: pageScore(citationsByPrompt(page.citing), lost),
      })),
    ...ownCitedPages(runs, before, keyOf, noise.rho).map((page) => ({
      ...rowOf(page),
      previous_answers: page.previous,
      change_verdict: page.verdict,
      score: 0,
    })),
  ];
  const basis = basisOf(answers);
  await storeCounts(
    db,
    project,
    {
      window: current,
      answers: basis.n_valid,
      previousAnswers: before.filter((run) => isValid(metricAnswerOf(run))).length,
      basis,
      otherBrands: brandMentions(answers)
        .filter((brand) => brand.role === 'unknown' && brand.answers >= OTHER_BRAND_ANSWERS)
        .slice(0, OTHER_BRANDS)
        .map((brand) => brand.name),
      sites: sites.filter((site) => fits(site.site)),
      pages: pages.filter((page) => fits(page.page_key)),
    },
    now,
  );
  return { answers: basis.n_valid, sites: sites.length, pages: pages.length };
}

/** The business profiles that may be a tracked brand's, by site, with whose they may be (step 09). */
function profilesInDoubt(runs: readonly SourceRun[]): Map<string, Set<string>> {
  const doubts = new Map<string, Set<string>>();
  for (const run of runs)
    for (const citation of run.extraction?.citations ?? [])
      for (const brandId of citation.review_brand_ids ?? []) {
        const site = citationSite(citation);
        doubts.set(site, (doubts.get(site) ?? new Set<string>()).add(brandId));
      }
  return doubts;
}

interface Counts {
  readonly window: DayWindow;
  readonly answers: number;
  readonly previousAnswers: number;
  readonly basis: MetricBasis;
  readonly otherBrands: readonly string[];
  readonly sites: readonly SiteRow[];
  readonly pages: readonly PageRow[];
}

/**
 * Puts the new counts in the old ones' place, in one transaction; a row whose counts are the same is
 * not written. A page no answer cites any more goes, unless a fix, a person's mark or a resolved gap
 * needs it: then its counts are 0. What reading a page found stays as it is.
 */
async function storeCounts(db: Db, project: MetricProject, counts: Counts, now: Date): Promise<void> {
  const { projectId, workspaceId } = project;
  await atomic(db, async (tx) => {
    await tx`
      insert into public.source_snapshots as s (project_id, workspace_id, window_from, window_to, answers,
                                                previous_answers, basis, other_brands, computed_at)
      values (${projectId}, ${workspaceId}, ${counts.window.from}, ${counts.window.to}, ${counts.answers},
              ${counts.previousAnswers}, ${json(tx, counts.basis)}, ${tx.array([...counts.otherBrands])}::text[],
              ${iso(now)})
      on conflict (project_id) do update set
        window_from = excluded.window_from, window_to = excluded.window_to, answers = excluded.answers,
        previous_answers = excluded.previous_answers, basis = excluded.basis,
        other_brands = excluded.other_brands, computed_at = excluded.computed_at`;

    await tx`
      delete from public.cited_sites s
      where s.project_id = ${projectId}
        and s.site <> all(${tx.array(counts.sites.map((site) => site.site))}::text[])`;
    await tx`
      insert into public.cited_sites as s (project_id, workspace_id, site, kind, class, subtype, brand_id,
                                           review_brand_ids, answers, naming, prompt_ids, engines, link_ids)
      select ${projectId}, ${workspaceId}, x.site, x.kind, x.class, x.subtype, b.id, x.review_brand_ids, x.answers,
             x.naming, x.prompt_ids, x.engines, x.link_ids
      from jsonb_to_recordset(${json(tx, counts.sites)}) as x(
        site text, kind public.citation_kind, class public.citation_class, subtype public.source_subtype,
        brand_id uuid, review_brand_ids uuid[], answers integer, naming integer, prompt_ids uuid[],
        engines public.engine[], link_ids uuid[])
      left join public.brands b on b.id = x.brand_id
      on conflict (project_id, site) do update set
        kind = excluded.kind, class = excluded.class, subtype = excluded.subtype, brand_id = excluded.brand_id,
        review_brand_ids = excluded.review_brand_ids, answers = excluded.answers, naming = excluded.naming,
        prompt_ids = excluded.prompt_ids, engines = excluded.engines, link_ids = excluded.link_ids
      where (s.kind, s.class, s.subtype, s.brand_id, s.review_brand_ids, s.answers, s.naming, s.prompt_ids,
             s.engines, s.link_ids)
        is distinct from
            (excluded.kind, excluded.class, excluded.subtype, excluded.brand_id, excluded.review_brand_ids,
             excluded.answers, excluded.naming, excluded.prompt_ids, excluded.engines, excluded.link_ids)`;

    const keys = tx.array(counts.pages.map((page) => page.page_key));
    await tx`
      delete from public.source_pages g
      where g.project_id = ${projectId} and g.page_key <> all(${keys}::text[])
        and g.names_us_at is null and g.resolved_at is null
        and not exists (select 1 from public.fixes f where f.source_page_id = g.id)`;
    await tx`
      update public.source_pages g
      set answers = 0, previous_answers = case when g.previous_answers is not null then 0 end,
          change_verdict = null, score = 0, prompt_ids = '{}', engines = '{}', link_ids = '{}'
      where g.project_id = ${projectId} and g.page_key <> all(${keys}::text[]) and g.answers > 0`;
    await tx`
      insert into public.source_pages as g (project_id, workspace_id, page_key, url, title, host, site, class, subtype,
                                            answers, previous_answers, change_verdict, score, prompt_ids, engines, link_ids)
      select ${projectId}, ${workspaceId}, x.page_key, x.url, x.title, x.host, x.site, x.class, x.subtype, x.answers,
             x.previous_answers, x.change_verdict, x.score, x.prompt_ids, x.engines, x.link_ids
      from jsonb_to_recordset(${json(tx, counts.pages)}) as x(
        page_key text, url text, title text, host text, site text, class public.citation_class,
        subtype public.source_subtype, answers integer, previous_answers integer,
        change_verdict public.metric_verdict, score integer, prompt_ids uuid[], engines public.engine[],
        link_ids uuid[])
      on conflict (project_id, page_key) do update set
        url = excluded.url, host = excluded.host, site = excluded.site, class = excluded.class,
        subtype = excluded.subtype, answers = excluded.answers, previous_answers = excluded.previous_answers,
        change_verdict = excluded.change_verdict, score = excluded.score, prompt_ids = excluded.prompt_ids,
        engines = excluded.engines, link_ids = excluded.link_ids,
        -- A page that was read is known by its own title from then on.
        title = case when g.page_kind is null then coalesce(excluded.title, g.title)
                     else coalesce(g.title, excluded.title) end
      where (g.url, g.host, g.site, g.class, g.subtype, g.answers, g.previous_answers, g.change_verdict,
             g.score, g.prompt_ids, g.engines, g.link_ids, coalesce(g.title, ''))
        is distinct from
            (excluded.url, excluded.host, excluded.site, excluded.class, excluded.subtype, excluded.answers,
             excluded.previous_answers, excluded.change_verdict, excluded.score, excluded.prompt_ids,
             excluded.engines, excluded.link_ids,
             coalesce(case when g.page_kind is null then excluded.title else g.title end, g.title, excluded.title, ''))`;
  });
}

// The questions of a fix, before and after ---------------------------------------------------------

/** A fix is measured until this long after it was done: five weeks, and a week for late answers. */
const MEASURED_FOR_DAYS = 50;

export interface MeasuredFixes {
  readonly measured: number;
  /** Fixes whose evidence supports "Won" and did not before. */
  readonly suggested: number;
}

/**
 * Measures the fixes that need it (section 4.7): one just marked done, for its "before", and, while
 * its weeks run, any whose project has new metrics. A fix a person has called Won keeps its support,
 * whatever later weeks say: the decision was made on what was there.
 */
export async function measureFixes(
  db: Db,
  now: Date,
  options: { readonly limit?: number; readonly noise?: NoiseParams } = {},
): Promise<MeasuredFixes> {
  const rest = iso(new Date(now.getTime() - SOURCES_REST_MS));
  const due = await db<
    {
      id: string;
      project_id: string;
      client_id: string;
      done_at: Date;
      won_supported: boolean;
      targets: { prompt_id: string; engines: Engine[] | null }[];
    }[]
  >`
    select f.id, f.project_id, b.id as client_id, f.done_at, f.won_supported,
           (select coalesce(jsonb_agg(jsonb_build_object('prompt_id', t.prompt_id, 'engines', t.engines)), '[]')
            from public.fix_targets t where t.fix_id = f.id) as targets
    from public.fixes f
    join public.projects p on p.id = f.project_id and p.status <> 'archived'
    join public.workspaces w on w.id = p.workspace_id and w.status = 'active'
    join public.brands b on b.project_id = p.id and b.role = 'client' and b.parent_brand_id is null
    where f.done_at is not null and (
      f.evidence_at is null
      or (f.evidence_at <= ${rest}::timestamptz
          and f.evidence_at < f.done_at + ${MEASURED_FOR_DAYS}::int * interval '1 day'
          and exists (select 1 from public.metric_requests r
                      where r.project_id = f.project_id and r.finished_at > f.evidence_at)
          and not exists (select 1 from public.metric_requests r
                          where r.project_id = f.project_id and r.finished_at is null)))
    order by f.evidence_at nulls first, f.id
    limit ${options.limit ?? 50}`;
  const rho = (options.noise ?? DEFAULT_NOISE).rho;
  let suggested = 0;
  for (const fix of due) {
    const evidence = await evidenceFor(db, {
      projectId: fix.project_id,
      clientBrandId: fix.client_id,
      done: fix.done_at,
      targets: fix.targets,
      rho,
    });
    const supports = suggestsWon(evidence);
    const [stored] = await db<{ id: string }[]>`
      update public.fixes f
      set evidence = ${json(db, evidence)}, evidence_at = ${iso(now)},
          won_supported = ${supports} or (f.status = 'won' and f.won_supported)
      -- Taken back or done again meanwhile, it has other weeks to measure.
      where f.id = ${fix.id} and date_trunc('milliseconds', f.done_at) = ${iso(fix.done_at)}::timestamptz
      returning f.id`;
    if (stored && supports && !fix.won_supported) suggested += 1;
  }
  return { measured: due.length, suggested };
}

/** A fix's before and after from the answers themselves, read for its questions and weeks only. */
export async function evidenceFor(
  db: Db,
  fix: {
    readonly projectId: string;
    readonly clientBrandId: string;
    readonly done: Date;
    readonly targets: readonly FixTarget[];
    readonly rho?: NoiseParams['rho'];
  },
): Promise<ReturnType<typeof fixEvidence>> {
  const windows = beforeAfterWindows(fix.done);
  const runs =
    fix.targets.length === 0
      ? []
      : await sourceRuns(db, fix.projectId, {
          from: windows.before.from,
          to: windows.after.to,
          prompts: fix.targets.map((target) => target.prompt_id),
          citations: 'none',
          brands: { id: fix.clientBrandId },
        });
  return fixEvidence({
    done: fix.done,
    targets: fix.targets,
    clientKey: fix.clientBrandId,
    answers: runs.map((run) => ({
      at: run.at,
      // Branded checks are not read at all.
      branded: false,
      version: run.version,
      answer: metricAnswerOf(run),
    })),
    ...(fix.rho ? { rho: fix.rho } : {}),
  });
}
