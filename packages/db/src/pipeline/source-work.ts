import {
  SOURCE_DAYS,
  SOURCE_PAGES_PER_MONTH,
  isThirdParty,
  siteLabelOf,
  type CitationClass,
  type FactField,
  type FixPriority,
  type FixStatus,
  type FixTarget,
  type FixType,
  type Market,
  type PageDecider,
  type PageVerdict,
  type SourceRequestKind,
  type SourceSubtype,
} from '@cq/core';
import { atomic, HOUR_MS, iso, json, MINUTE_MS, type Db } from './db';
import type { MeteredCall } from './extractions';
import { isTracked, projectSourceWindows } from './sources';

/*
 * The work source gaps ask of the worker (step 12): a cited page to read (F5-04, F5-05), the client's
 * own site to check (F5-07, F5-08) and a fix's brief to write (F5-10). The schedule files most of it
 * here; people file the rest from the screens. A request whose worker stopped is taken again after ten
 * minutes, three times at most. What a request finds and that it is done are stored together. Workers
 * and tools only, on the service connection (S03-01).
 */

const DAY_MS = 24 * HOUR_MS;

const daysBefore = (now: Date, days: number): string => iso(new Date(now.getTime() - days * DAY_MS));
const tomorrow = (now: Date): string => iso(new Date(now.getTime() + DAY_MS));

/** A request left running this long is taken again: a site check reads ten pages, some of them slow. */
export const SOURCE_STALE_MS = 10 * MINUTE_MS;
export const SOURCE_MAX_ATTEMPTS = 3;
/** Requests are kept longer than the 30 days a project's pages are counted over. */
export const SOURCE_KEEP_DAYS = 35;

/** What the screen says of a request whose last attempt was interrupted. */
export const SOURCE_INTERRUPTED = 'This was interrupted before it was done. Ask for it again.';

// Filing the schedule's work -----------------------------------------------------------------------

/**
 * Asks for the pages of a project that are due to be read (sections 4.1 and 4.2), the highest scores
 * first: those on sites that never name the client, and those in the gap list already, when they were
 * never read, are due again, or were searched for other names than `names` (the keys of today's
 * names). A project has 200 pages read in 30 days at most (S12-07); a page counted among them may be
 * looked at again, because its stored copy serves. Returns how many were asked for.
 */
export async function filePageChecks(
  db: Db,
  { projectId, workspaceId }: { readonly projectId: string; readonly workspaceId: string },
  names: readonly string[],
  now: Date,
): Promise<number> {
  const since = daysBefore(now, SOURCE_DAYS);
  const [counted] = await db<{ pages: number }[]>`
    select count(distinct page_id)::int as pages from public.source_requests
    where project_id = ${projectId} and kind = 'page_check' and created_at > ${since}::timestamptz`;
  const due = await db<
    {
      id: string;
      url: string;
      score: number;
      answers: number;
      verdict: PageVerdict | null;
      citing: number;
      naming: number;
      counted: boolean;
    }[]
  >`
    select g.id, g.url, g.score, g.answers, g.verdict, s.answers as citing, s.naming,
           exists (select 1 from public.source_requests r
                   where r.page_id = g.id and r.created_at > ${since}::timestamptz) as counted
    from public.source_pages g
    join public.cited_sites s on s.project_id = g.project_id and s.site = g.site
    where g.project_id = ${projectId} and g.answers > 0 and g.class in ('third_party', 'community')
      and g.names_us_at is null
      and (g.recheck_at <= ${iso(now)}::timestamptz
           or (g.verdict is null and g.recheck_at is null)
           or (g.verdict is not null and coalesce(g.brands_key, '') <> all(${db.array([...names])}::text[])))
      and not exists (select 1 from public.source_requests r
                      where r.page_id = g.id and r.state in ('pending', 'running'))`;
  const wanted = due
    .filter(
      (page) =>
        siteLabelOf(page.citing, page.naming) === 'missing' ||
        page.verdict === 'rivals_not_you' ||
        page.verdict === 'not_sure',
    )
    .sort((a, b) => b.score - a.score || b.answers - a.answers || a.url.localeCompare(b.url));
  const wantedIds = new Set(wanted.map((page) => page.id));
  const settled = due.filter((page) => !wantedIds.has(page.id)).map((page) => page.id);
  let left = SOURCE_PAGES_PER_MONTH - (counted?.pages ?? 0);
  const asked = wanted.filter((page) => {
    if (page.counted) return true;
    left -= 1;
    return left >= 0;
  });
  // A page nobody needs read again is not looked at again for its date.
  if (settled.length > 0)
    await db`
      update public.source_pages set recheck_at = null
      where id = any(${db.array(settled)}::uuid[]) and recheck_at <= ${iso(now)}::timestamptz`;
  if (asked.length === 0) return 0;
  const filed = await db<{ id: string }[]>`
    insert into public.source_requests (workspace_id, project_id, kind, page_id, created_at)
    select ${workspaceId}, ${projectId}, 'page_check', x.id,
           ${iso(now)}::timestamptz + x.place * interval '1 microsecond'
    from unnest(${db.array(asked.map((page) => page.id))}::uuid[]) with ordinality as x(id, place)
    on conflict do nothing
    returning id`;
  return filed.length;
}

/**
 * Asks for the monthly check of every client's own site (section 4.4), from the 1st of the month
 * (UTC): the tracked projects of an earlier month whose site was not checked since. One that failed
 * is asked for again the next day. Returns how many were asked for.
 */
export async function fileSiteChecks(db: Db, now: Date): Promise<number> {
  const month = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
  const filed = await db<{ id: string }[]>`
    insert into public.source_requests (workspace_id, project_id, kind, created_at)
    select p.workspace_id, p.id, 'site_check', ${iso(now)}
    from public.projects p
    join public.workspaces w on w.id = p.workspace_id and w.status = 'active'
    where p.kind = 'tracking' and ${isTracked(db)} and p.created_at < ${month}::timestamptz
      and exists (select 1 from public.project_domains d where d.project_id = p.id)
      and exists (select 1 from public.brands b
                  where b.project_id = p.id and b.role = 'client' and b.parent_brand_id is null)
      and not exists (select 1 from public.site_checks c
                      where c.project_id = p.id and c.checked_at >= ${month}::timestamptz)
      and not exists (select 1 from public.source_requests r
                      where r.project_id = p.id and r.kind = 'site_check'
                        and (r.state in ('pending', 'running') or r.created_at > ${daysBefore(now, 1)}::timestamptz))
    on conflict do nothing
    returning id`;
  return filed.length;
}

// Requests ------------------------------------------------------------------------------------------

export interface ClaimedSourceRequest {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly kind: SourceRequestKind;
  readonly pageId: string | null;
  /** The site of the page to read; null for other kinds. */
  readonly site: string | null;
  readonly fixId: string | null;
  /** Read again now, not from our copy: anything read since `createdAt` is new enough. */
  readonly fresh: boolean;
  readonly createdAt: Date;
  /** This attempt's number, from 1. */
  readonly attempts: number;
}

/**
 * Takes up to `limit` waiting requests and marks them running: people's first, then the schedule's
 * (unless `peoples` keeps to the first), the oldest of each first. Requests abandoned after their last
 * attempt are marked failed first, so the screens stop waiting for them.
 */
export async function claimSourceRequests(
  db: Db,
  now: Date,
  limit: number,
  options: { readonly peoples?: boolean } = {},
): Promise<ClaimedSourceRequest[]> {
  const staleBefore = iso(new Date(now.getTime() - SOURCE_STALE_MS));
  await db`
    with abandoned as (
      update public.source_requests
      set state = 'failed', finished_at = ${iso(now)}, failure = ${SOURCE_INTERRUPTED}
      where state = 'running' and started_at <= ${staleBefore}::timestamptz and attempts >= ${SOURCE_MAX_ATTEMPTS}
      returning page_id)
    update public.source_pages g set recheck_at = ${tomorrow(now)}
    from abandoned where g.id = abandoned.page_id and g.names_us_at is null`;
  // Chosen in a CTE, which runs once. Inside `id in (…)` Postgres may run the select again for each row it
  // meets: it then skips the rows just taken, finds others, and goes past the limit.
  const rows = await db<
    {
      id: string;
      workspace_id: string;
      project_id: string;
      kind: SourceRequestKind;
      page_id: string | null;
      site: string | null;
      fix_id: string | null;
      fresh: boolean;
      scheduled: boolean;
      created_at: Date;
      attempts: number;
    }[]
  >`
    with due as (
      select r.id from public.source_requests r
      join public.projects p on p.id = r.project_id and p.status <> 'archived'
      join public.workspaces w on w.id = r.workspace_id and w.status = 'active'
      where (r.state = 'pending' or (r.state = 'running' and r.started_at <= ${staleBefore}::timestamptz))
        and (r.requested_by is not null or not ${options.peoples ?? false})
      order by r.requested_by is null, r.created_at, r.id
      limit ${limit}
      for update of r skip locked)
    update public.source_requests r set state = 'running', started_at = ${iso(now)}, attempts = r.attempts + 1
    from due where r.id = due.id
    returning r.id, r.workspace_id, r.project_id, r.kind, r.page_id, r.fix_id, r.fresh, r.created_at,
              r.attempts, r.requested_by is null as scheduled,
              (select g.site from public.source_pages g where g.id = r.page_id) as site`;
  // An update returns its rows in no particular order: as they were chosen, then.
  rows.sort(
    (a, b) =>
      Number(a.scheduled) - Number(b.scheduled) ||
      a.created_at.getTime() - b.created_at.getTime() ||
      a.id.localeCompare(b.id),
  );
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    kind: row.kind,
    pageId: row.page_id,
    site: row.site,
    fixId: row.fix_id,
    fresh: row.fresh,
    createdAt: row.created_at,
    attempts: row.attempts,
  }));
}

/** The calls to a model a request made, each metered once (F8-21), whatever became of the request. */
async function meter(tx: Db, id: string, calls: readonly MeteredCall[], now: Date): Promise<void> {
  if (calls.length === 0) return;
  await tx`
    insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, currency, source,
                                     occurred_at)
    select r.workspace_id, r.project_id, 'llm_call', 1, c.cost, 'USD', c.source, ${iso(now)}
    from public.source_requests r
    cross join unnest(${tx.array(calls.map((call) => call.costMicros))}::bigint[],
                      ${tx.array(calls.map((call) => call.source))}::text[]) as c(cost, source)
    where r.id = ${id}
    on conflict (source) do nothing`;
}

/** Closes a request; false when it was no longer running, and its result is not to be stored. */
async function close(
  tx: Db,
  id: string,
  calls: readonly MeteredCall[],
  now: Date,
  failure: string | null = null,
): Promise<boolean> {
  await meter(tx, id, calls, now);
  const rows = await tx<{ id: string }[]>`
    update public.source_requests
    set state = ${failure === null ? 'done' : 'failed'}, failure = ${failure}, finished_at = ${iso(now)}
    where id = ${id} and state = 'running'
    returning id`;
  return rows.length === 1;
}

/** A request with nothing left to do: its fix or page has gone, or a person has settled it. */
export const closeSourceRequest = (db: Db, id: string, now: Date): Promise<boolean> =>
  atomic(db, (tx) => close(tx, id, [], now));

/** An attempt that failed, back in the queue for the next run; the calls it made were made. */
export async function retrySourceRequest(
  db: Db,
  id: string,
  calls: readonly MeteredCall[],
  now: Date,
): Promise<void> {
  await atomic(db, async (tx) => {
    await meter(tx, id, calls, now);
    await tx`update public.source_requests set state = 'pending' where id = ${id} and state = 'running'`;
  });
}

/**
 * A request that failed its last attempt: the screens show why. A page nobody could read is tried
 * again tomorrow, not at the next count.
 */
export async function failSourceRequest(
  db: Db,
  id: string,
  failure: string,
  calls: readonly MeteredCall[],
  now: Date,
): Promise<void> {
  await atomic(db, async (tx) => {
    if (!(await close(tx, id, calls, now, failure))) return;
    await tx`
      update public.source_pages g set recheck_at = ${tomorrow(now)}
      from public.source_requests r
      where r.id = ${id} and g.id = r.page_id and g.names_us_at is null`;
  });
}

/** Forgets requests older than 35 days; returns how many. */
export async function forgetSourceRequests(db: Db, now: Date): Promise<number> {
  const rows = await db`
    delete from public.source_requests
    where created_at < ${daysBefore(now, SOURCE_KEEP_DAYS)}::timestamptz and state in ('done', 'failed')
    returning id`;
  return rows.length;
}

// A cited page --------------------------------------------------------------------------------------

export interface PageToCheck {
  readonly id: string;
  readonly url: string;
  /** The title the engines cite it by, all there is to read of a PDF. */
  readonly title: string | null;
  readonly class: CitationClass;
  /** What the last reading found, and when the page was read. */
  readonly verdict: PageVerdict | null;
  readonly checkedAt: Date | null;
}

/** The page of a request; null when it has gone or a person has marked it, so there is nothing to read. */
export async function pageToCheck(db: Db, pageId: string): Promise<PageToCheck | null> {
  const [row] = await db<
    {
      id: string;
      url: string;
      title: string | null;
      class: CitationClass;
      verdict: PageVerdict | null;
      checked_at: Date | null;
    }[]
  >`
    select id, url, title, class, verdict, checked_at from public.source_pages
    where id = ${pageId} and names_us_at is null`;
  if (!row || !isThirdParty(row.class)) return null;
  return {
    id: row.id,
    url: row.url,
    title: row.title,
    class: row.class,
    verdict: row.verdict,
    checkedAt: row.checked_at,
  };
}

/** The brands a project's answers name and nobody tracks, as its last count found them. */
export async function otherBrandNames(db: Db, projectId: string): Promise<string[]> {
  const [row] = await db<{ other_brands: string[] }[]>`
    select other_brands from public.source_snapshots where project_id = ${projectId}`;
  return row?.other_brands ?? [];
}

/** What reading a page found, as it is stored (F5-05). */
export interface CheckedPage {
  readonly title: string | null;
  readonly verdict: PageVerdict;
  readonly decidedBy: PageDecider | null;
  readonly reason: string | null;
  readonly kind: 'page' | 'video' | 'pdf' | null;
  readonly named: readonly { readonly id: string | null; readonly name: string }[];
  readonly snippet: string | null;
  readonly paymentNote: string | null;
  /** When the page was read: before today when our stored copy served. */
  readonly checkedAt: Date;
  readonly recheckAt: Date;
  /** The names it was searched for. */
  readonly brandsKey: string;
}

/**
 * Stores what a page says and closes the request. A page that starts to list rivals without the client
 * is a gap from the day it was read; one that then names the client is resolved from that day (F5-05).
 * A page that names nobody any more is neither. A person's mark is never overwritten.
 */
export async function storePageCheck(
  db: Db,
  request: Pick<ClaimedSourceRequest, 'id'> & { readonly pageId: string },
  page: CheckedPage,
  calls: readonly MeteredCall[],
  now: Date,
): Promise<boolean> {
  const readAt = iso(page.checkedAt);
  return atomic(db, async (tx) => {
    if (!(await close(tx, request.id, calls, now))) return false;
    await tx`
      update public.source_pages g
      set title = coalesce(${page.title}, g.title), verdict = ${page.verdict}, decided_by = ${page.decidedBy},
          reason = ${page.reason}, page_kind = ${page.kind}, named = ${json(tx, page.named)},
          snippet = ${page.snippet}, payment_note = ${page.paymentNote}, checked_at = ${readAt},
          recheck_at = ${iso(page.recheckAt)}, brands_key = ${page.brandsKey},
          gap_since = case ${page.verdict}::public.page_verdict
            when 'rivals_not_you' then
              case when g.gap_since is null or g.resolved_at is not null then ${readAt}::timestamptz else g.gap_since end
            when 'no_rivals' then null
            else g.gap_since end,
          resolved_at = case ${page.verdict}::public.page_verdict
            when 'names_you' then
              case when g.gap_since is not null then coalesce(g.resolved_at, ${readAt}::timestamptz) end
            when 'rivals_not_you' then null
            when 'no_rivals' then null
            else g.resolved_at end
      where g.id = ${request.pageId} and g.names_us_at is null`;
    return true;
  });
}

/**
 * The page could not be read this time, and what the last reading found still stands, with its date:
 * only when it is tried again changes. A person who asked is told why (`failure`).
 */
export async function postponePageCheck(
  db: Db,
  request: Pick<ClaimedSourceRequest, 'id'> & { readonly pageId: string },
  next: { readonly recheckAt: Date; readonly failure: string | null },
  now: Date,
): Promise<void> {
  await atomic(db, async (tx) => {
    if (!(await close(tx, request.id, [], now, next.failure))) return;
    await tx`
      update public.source_pages set recheck_at = ${iso(next.recheckAt)}
      where id = ${request.pageId} and names_us_at is null`;
  });
}

// The client's own site -----------------------------------------------------------------------------

/** What a site check needs of a project beside its brands and facts (`projectForExtraction`). */
export interface SiteOfProject {
  /** The primary domain, where the domain check found that it leads. */
  readonly domain: string;
  /** The questions being asked now. */
  readonly questions: readonly {
    readonly id: string;
    readonly text: string;
    readonly intent: 'discovery' | 'comparison' | 'problem' | 'price' | 'brand';
    readonly branded: boolean;
  }[];
  /** The client's pages the answers cite, the most cited first. */
  readonly cited: readonly {
    readonly url: string;
    readonly title: string | null;
    readonly prompts: readonly string[];
  }[];
  /** What the answers of its 30 days say against the facts sheet, and to which questions. */
  readonly claims: readonly {
    readonly field: FactField;
    readonly value: string;
    readonly prompts: readonly string[];
  }[];
  /** The fixes earlier checks added. */
  readonly fixes: readonly { readonly finding: string; readonly status: FixStatus }[];
  /** `SiteFindings` of the last check, as stored; null before the first. */
  readonly lastFindings: unknown;
}

/** Null when the project has gone or has no domain. */
export async function siteOfProject(db: Db, projectId: string, now: Date): Promise<SiteOfProject | null> {
  const [domain] = await db<{ domain: string }[]>`
    select coalesce(final_domain, domain) as domain from public.project_domains
    where project_id = ${projectId} order by is_primary desc, created_at, id limit 1`;
  if (!domain) return null;
  const questions = await db<SiteOfProject['questions'][number][]>`
    select id, text, intent, is_branded as branded from public.prompts
    where project_id = ${projectId} and superseded_at is null and status = 'active'
    order by priority_rank nulls last, created_at, id`;
  const cited = await db<SiteOfProject['cited'][number][]>`
    select url, title, prompt_ids as prompts from public.source_pages
    where project_id = ${projectId} and class = 'own' and answers > 0
    order by answers desc, url`;
  const { current } = await projectSourceWindows(db, projectId, now);
  const claims = await db<SiteOfProject['claims'][number][]>`
    with recursive versions as (
      select id, id as head, supersedes_id from public.prompts
      where project_id = ${projectId} and superseded_at is null
      union all
      select q.id, v.head, q.supersedes_id
      from versions v join public.prompts q on q.id = v.supersedes_id
    )
    select x.item->>'fact_field' as field, x.item->>'claimed_value' as value, array_agg(distinct v.head) as prompts
    from public.checks c
    join versions v on v.id = c.prompt_version_id
    join public.answer_links l on l.check_id = c.id
    join public.extractions e on e.answer_id = l.answer_id and e.project_id = l.project_id
    cross join lateral jsonb_array_elements(e.claims) as x(item)
    where c.project_id = ${projectId} and c.scheduled_for >= ${`${current.from}T00:00:00Z`}::timestamptz
      and x.item->>'contradicts' = 'true'
    group by 1, 2
    order by 1, 2`;
  const fixes = await db<SiteOfProject['fixes'][number][]>`
    select finding, status from public.fixes where project_id = ${projectId} and finding is not null`;
  const [last] = await db<{ findings: unknown }[]>`
    select findings from public.site_checks where project_id = ${projectId}
    order by checked_at desc, id desc limit 1`;
  return {
    domain: domain.domain,
    questions: [...questions],
    cited: [...cited],
    claims: [...claims],
    fixes: [...fixes],
    lastFindings: last?.findings ?? null,
  };
}

/** A fix a site check adds to the list. */
export interface FoundFix {
  readonly finding: string;
  readonly type: FixType;
  readonly title: string;
  readonly page_url: string | null;
  readonly note: string;
  readonly priority: FixPriority;
  readonly targets: readonly FixTarget[];
}

export interface FoundOnSite {
  /** The pages that could be read. */
  readonly pages: number;
  /** `SiteFindings` in `@cq/source-gaps`. */
  readonly findings: unknown;
  readonly fixes: readonly FoundFix[];
}

/**
 * Stores a check of the client's site, adds its fixes to the list with their questions, asks for their
 * briefs, and closes the request, in one transaction. A finding that has a fix under way keeps that
 * one. Returns how many fixes were added; null when another attempt closed the request.
 */
export async function storeSiteCheck(
  db: Db,
  request: Pick<ClaimedSourceRequest, 'id' | 'projectId' | 'workspaceId'>,
  found: FoundOnSite,
  calls: readonly MeteredCall[],
  now: Date,
): Promise<number | null> {
  const { projectId, workspaceId } = request;
  return atomic(db, async (tx) => {
    if (!(await close(tx, request.id, calls, now))) return null;
    await tx`
      insert into public.site_checks (workspace_id, project_id, checked_at, pages, findings)
      values (${workspaceId}, ${projectId}, ${iso(now)}, ${found.pages}, ${json(tx, found.findings)})`;
    if (found.fixes.length === 0) return 0;
    const added = await tx<{ id: string; finding: string }[]>`
      insert into public.fixes (workspace_id, project_id, type, title, page_url, finding, finding_note, priority,
                                created_at)
      select ${workspaceId}, ${projectId}, x.type, x.title,
             case when char_length(x.page_url) <= 2000 then x.page_url end, x.finding, x.note, x.priority,
             ${iso(now)}::timestamptz + x.place * interval '1 microsecond'
      from rows from (jsonb_to_recordset(${json(tx, found.fixes)}) as (
             type public.fix_type, title text, page_url text, finding text, note text, priority public.fix_priority))
           with ordinality as x(type, title, page_url, finding, note, priority, place)
      on conflict do nothing
      returning id, finding`;
    const targets = added.flatMap(({ id, finding }) =>
      (found.fixes.find((fix) => fix.finding === finding)?.targets ?? []).map((target) => ({
        fix_id: id,
        ...target,
      })),
    );
    await tx`
      insert into public.fix_targets (fix_id, prompt_id, project_id, workspace_id, engines)
      select x.fix_id, q.id, ${projectId}, ${workspaceId}, x.engines
      from jsonb_to_recordset(${json(tx, targets)}) as x(fix_id uuid, prompt_id uuid, engines public.engine[])
      join public.prompts q on q.id = x.prompt_id and q.project_id = ${projectId} and q.superseded_at is null
      on conflict do nothing`;
    await tx`
      insert into public.source_requests (workspace_id, project_id, kind, fix_id, created_at)
      select ${workspaceId}, ${projectId}, 'brief', x.id, ${iso(now)}
      from unnest(${tx.array(added.map((fix) => fix.id))}::uuid[]) as x(id)
      on conflict do nothing`;
    return added.length;
  });
}

// A fix's brief -------------------------------------------------------------------------------------

/** A fix and what its brief is written from (F5-10). */
export interface FixToBrief {
  readonly id: string;
  readonly type: FixType;
  readonly title: string;
  readonly finding: string | null;
  readonly url: string | null;
  readonly notes: string;
  /** The cited page it came from, as it was checked. */
  readonly page: {
    readonly url: string;
    readonly title: string | null;
    readonly site: string;
    readonly class: CitationClass;
    readonly subtype: SourceSubtype | null;
    readonly kind: string | null;
    /** `NamedBrand[]` in `@cq/source-gaps`, as stored. */
    readonly named: unknown;
    readonly snippet: string | null;
    readonly payment: string | null;
    readonly answers: number;
  } | null;
  readonly targets: readonly (FixTarget & { readonly text: string })[];
  readonly client: { readonly domain: string | null; readonly market: Market };
  /** The questions the project asks that do not name the client: they say what it sells. */
  readonly questions: readonly string[];
  /** The agency that works for the client; null for a brand's own workspace. */
  readonly agency: string | null;
  /** The brief it has, `FixBrief` in `@cq/source-gaps`, as stored; null before the first. */
  readonly brief: unknown;
}

export async function fixToBrief(db: Db, fixId: string): Promise<FixToBrief | null> {
  const [row] = await db<(Omit<FixToBrief, 'client'> & { domain: string | null; market: Market })[]>`
    select f.id, f.type, f.title, f.finding_note as finding, f.page_url as url, f.notes, f.brief,
           case when g.id is not null then jsonb_build_object(
             'url', g.url, 'title', g.title, 'site', g.site, 'class', g.class, 'subtype', g.subtype,
             'kind', g.page_kind, 'named', g.named, 'snippet', g.snippet, 'payment', g.payment_note,
             'answers', g.answers) end as page,
           (select coalesce(jsonb_agg(jsonb_build_object('prompt_id', q.id, 'engines', t.engines, 'text', q.text)
                                      order by q.priority_rank nulls last, q.created_at, q.id), '[]')
            from public.fix_targets t join public.prompts q on q.id = t.prompt_id
            where t.fix_id = f.id) as targets,
           (select coalesce(jsonb_agg(q.text order by q.created_at, q.id), '[]')
            from public.prompts q
            where q.project_id = f.project_id and q.superseded_at is null and q.status = 'active'
              and not q.is_branded) as questions,
           (select coalesce(d.final_domain, d.domain) from public.project_domains d
            where d.project_id = f.project_id order by d.is_primary desc, d.created_at, d.id limit 1) as domain,
           p.market, case when w.type = 'agency' then w.name end as agency
    from public.fixes f
    join public.projects p on p.id = f.project_id
    join public.workspaces w on w.id = f.workspace_id
    left join public.source_pages g on g.id = f.source_page_id
    where f.id = ${fixId}`;
  if (!row) return null;
  const { domain, market, ...fix } = row;
  return { ...fix, client: { domain, market } };
}

/** Stores a fix's brief and closes the request; false when another attempt closed it. */
export async function storeBrief(
  db: Db,
  request: Pick<ClaimedSourceRequest, 'id'> & { readonly fixId: string },
  brief: unknown,
  calls: readonly MeteredCall[],
  now: Date,
): Promise<boolean> {
  return atomic(db, async (tx) => {
    if (!(await close(tx, request.id, calls, now))) return false;
    await tx`
      update public.fixes set brief = ${json(tx, brief)}, brief_at = ${iso(now)} where id = ${request.fixId}`;
    return true;
  });
}
