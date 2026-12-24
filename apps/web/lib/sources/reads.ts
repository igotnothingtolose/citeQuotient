import { FIX_STATUSES, isOpenFix, type SourceRequestKind } from '@cq/core';
import { ownTitle } from '@cq/source-gaps/words';
import type {
  CitedSiteRow,
  FixRow,
  FixTargetRow,
  SiteCheckRow,
  SourcePageRow,
  SourceRequestRow,
  SourceSnapshotRow,
  WorkspacePersonRow,
} from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import type { SourceTab } from './address';

/*
 * What the Sources screen and the fix list read (step 12), with the signed-in person's session (SP-05):
 * the counts the worker made with the metric layer (SP-34), what it found on each page and on the
 * client's own site, the fixes, and what it has been asked to do. A screen computes none of it again.
 */

/** Rows per request: the Data API returns at most 1,000. */
const PAGE = 1000;

interface Answered<T> {
  readonly data: T[] | null;
  readonly error: { readonly message: string } | null;
}

/** Every row of a query, a page at a time. */
export async function all<T>(
  what: string,
  ask: (from: number, to: number) => PromiseLike<Answered<T>>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await ask(start, start + PAGE - 1);
    if (error) throw new Error(`Could not read ${what}: ${error.message}`);
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return rows;
  }
}

/** Which answers the project's sources were counted from, or null before the first count. */
export async function fetchSnapshot(
  supabase: AppSupabase,
  projectId: string,
): Promise<SourceSnapshotRow | null> {
  const { data, error } = await supabase
    .from('source_snapshots')
    .select('*')
    .eq('project_id', projectId)
    .maybeSingle();
  if (error) throw new Error(`Could not read source counts: ${error.message}`);
  return data;
}

/** Sites that are neither the client's nor a rival's (`isThirdParty` in `@cq/core`). */
const OTHERS = ['third_party', 'community'] as const;

/** Everything of a cited page but the answers behind its count, which only the answers list needs. */
export type ReadPage = Pick<
  SourcePageRow,
  | 'id'
  | 'url'
  | 'title'
  | 'site'
  | 'class'
  | 'subtype'
  | 'answers'
  | 'score'
  | 'prompt_ids'
  | 'engines'
  | 'verdict'
  | 'decided_by'
  | 'reason'
  | 'page_kind'
  | 'named'
  | 'snippet'
  | 'payment_note'
  | 'checked_at'
  | 'resolved_at'
  | 'names_us_at'
>;
const READ_PAGE =
  'id, url, title, site, class, subtype, answers, score, prompt_ids, engines, verdict, decided_by, reason, page_kind, named, snippet, payment_note, checked_at, resolved_at, names_us_at' as const;

/** The pages of others that have been checked, whatever was found (F5-05). */
export const fetchReadPages = (supabase: AppSupabase, projectId: string): Promise<ReadPage[]> =>
  all('cited pages', (from, to) =>
    supabase
      .from('source_pages')
      .select(READ_PAGE)
      .eq('project_id', projectId)
      .in('class', OTHERS)
      .not('verdict', 'is', null)
      .order('score', { ascending: false })
      .order('id')
      .range(from, to),
  );

/** The site of each cited page nobody has checked yet. */
export const fetchUnreadPages = (
  supabase: AppSupabase,
  projectId: string,
): Promise<Pick<SourcePageRow, 'id' | 'site'>[]> =>
  all('cited pages', (from, to) =>
    supabase
      .from('source_pages')
      .select('id, site')
      .eq('project_id', projectId)
      .in('class', OTHERS)
      .is('verdict', null)
      .gte('answers', 1)
      .order('id')
      .range(from, to),
  );

export type SiteOfAnswers = Omit<CitedSiteRow, 'project_id' | 'workspace_id' | 'link_ids'>;

/** Every site and business profile the answers cite, the most cited first (F5-02). */
export const fetchSites = (supabase: AppSupabase, projectId: string): Promise<SiteOfAnswers[]> =>
  all('cited sites', (from, to) =>
    supabase
      .from('cited_sites')
      .select('site, kind, class, subtype, brand_id, review_brand_ids, answers, naming, prompt_ids, engines')
      .eq('project_id', projectId)
      .order('answers', { ascending: false })
      .order('site')
      .range(from, to),
  );

export type CountedPage = Pick<
  SourcePageRow,
  | 'id'
  | 'url'
  | 'title'
  | 'site'
  | 'answers'
  | 'previous_answers'
  | 'change_verdict'
  | 'prompt_ids'
  | 'engines'
  | 'verdict'
  | 'checked_at'
>;
const COUNTED_PAGE =
  'id, url, title, site, answers, previous_answers, change_verdict, prompt_ids, engines, verdict, checked_at' as const;

/** The pages of one site the answers cite, the most cited first (F5-01). */
export const fetchPagesOfSite = (
  supabase: AppSupabase,
  projectId: string,
  site: string,
): Promise<CountedPage[]> =>
  all('cited pages', (from, to) =>
    supabase
      .from('source_pages')
      .select(COUNTED_PAGE)
      .eq('project_id', projectId)
      .eq('site', site)
      .gte('answers', 1)
      .order('answers', { ascending: false })
      .order('url')
      .range(from, to),
  );

/** The client's own pages the answers cite, the most cited first (F5-03). */
export const fetchOwnPages = (supabase: AppSupabase, projectId: string): Promise<CountedPage[]> =>
  all('own pages', (from, to) =>
    supabase
      .from('source_pages')
      .select(COUNTED_PAGE)
      .eq('project_id', projectId)
      .eq('class', 'own')
      .gte('answers', 1)
      .order('answers', { ascending: false })
      .order('url')
      .range(from, to),
  );

/** The latest check of the client's own site, or null before the first (F5-07). */
export async function fetchSiteCheck(
  supabase: AppSupabase,
  projectId: string,
): Promise<Pick<SiteCheckRow, 'checked_at' | 'pages' | 'findings'> | null> {
  const { data, error } = await supabase
    .from('site_checks')
    .select('checked_at, pages, findings')
    .eq('project_id', projectId)
    .order('checked_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read site checks: ${error.message}`);
  return data;
}

/** A fix as the Sources screen points to it: from its page or its finding, by its status. */
export type FixOfSource = Pick<
  FixRow,
  'id' | 'status' | 'source_page_id' | 'finding' | 'brief_at' | 'won_at' | 'created_at'
>;

export const fetchFixesOfSources = (supabase: AppSupabase, projectId: string): Promise<FixOfSource[]> =>
  all('fixes', (from, to) =>
    supabase
      .from('fixes')
      .select('id, status, source_page_id, finding, brief_at, won_at, created_at')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to),
  );

export type RequestOfSource = Pick<
  SourceRequestRow,
  'page_id' | 'state' | 'requested_by' | 'fresh' | 'created_at' | 'finished_at' | 'failure'
>;

/**
 * What was asked of the worker for a project's pages, its own site, or a fix's brief, the newest first.
 */
export const fetchRequests = (
  supabase: AppSupabase,
  projectId: string,
  kind: SourceRequestKind,
  fixId?: string,
): Promise<RequestOfSource[]> =>
  all('source requests', (from, to) => {
    const asked = supabase
      .from('source_requests')
      .select('page_id, state, requested_by, fresh, created_at, finished_at, failure')
      .eq('project_id', projectId)
      .eq('kind', kind);
    return (fixId === undefined ? asked : asked.eq('fix_id', fixId))
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to);
  });

// The fix list --------------------------------------------------------------------------------------

/** A fix as the list shows it. Its brief is read with the one that is open. */
export type FixOfList = Pick<
  FixRow,
  | 'id'
  | 'type'
  | 'title'
  | 'page_url'
  | 'source_page_id'
  | 'finding_note'
  | 'priority'
  | 'status'
  | 'owner_role'
  | 'owner_id'
  | 'due_on'
  | 'notes'
  | 'created_at'
  | 'done_at'
  | 'won_at'
  | 'won_note'
  | 'evidence'
  | 'won_supported'
  | 'dismissed_weeks'
>;

/** A project's fixes, the newest first; `fixLines` puts them in the order the list shows. */
export const fetchFixes = (supabase: AppSupabase, projectId: string): Promise<FixOfList[]> =>
  all('fixes', (from, to) =>
    supabase
      .from('fixes')
      .select(
        'id, type, title, page_url, source_page_id, finding_note, priority, status, owner_role, owner_id, due_on, notes, created_at, done_at, won_at, won_note, evidence, won_supported, dismissed_weeks',
      )
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to),
  );

export type TargetOfFix = Pick<FixTargetRow, 'fix_id' | 'prompt_id' | 'engines'>;

/** The questions of a project's fixes, each as it is asked now (F5-09). */
export const fetchFixTargets = (supabase: AppSupabase, projectId: string): Promise<TargetOfFix[]> =>
  all('target questions', (from, to) =>
    supabase
      .from('fix_targets')
      .select('fix_id, prompt_id, engines')
      .eq('project_id', projectId)
      .order('fix_id')
      .order('prompt_id')
      .range(from, to),
  );

/** The brief of one fix, and when it was written; null until it is (F5-10). */
export async function fetchBrief(
  supabase: AppSupabase,
  projectId: string,
  fixId: string,
): Promise<Pick<FixRow, 'brief' | 'brief_at'> | null> {
  const { data, error } = await supabase
    .from('fixes')
    .select('brief, brief_at')
    .eq('project_id', projectId)
    .eq('id', fixId)
    .maybeSingle();
  if (error) throw new Error(`Could not read a brief: ${error.message}`);
  return data;
}

export type PageOfFix = Pick<SourcePageRow, 'id' | 'answers' | 'named'>;

/**
 * The page a fix is about among those the answers cite: the one it came from, else the one with its
 * address. Null when no answer has cited it.
 */
export async function fetchPageOfFix(
  supabase: AppSupabase,
  projectId: string,
  fix: Pick<FixRow, 'source_page_id' | 'page_url'>,
): Promise<PageOfFix | null> {
  if (fix.source_page_id === null && fix.page_url === null) return null;
  const pages = supabase.from('source_pages').select('id, answers, named').eq('project_id', projectId);
  const { data, error } = await (
    fix.source_page_id === null ? pages.eq('url', fix.page_url ?? '') : pages.eq('id', fix.source_page_id)
  )
    .order('answers', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read a fix’s page: ${error.message}`);
  return data;
}

/** The people a fix can be given to, by name (F5-09). */
export async function fetchPeople(supabase: AppSupabase, workspaceId: string): Promise<WorkspacePersonRow[]> {
  const { data, error } = await supabase.rpc('workspace_people', { p_workspace_id: workspaceId });
  if (error) throw new Error(`Could not read who is in the workspace: ${error.message}`);
  return data;
}

/** How many fixes of each project are still to be done: the count in the menu. */
export async function fetchOpenFixes(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<Map<string, number>> {
  const rows = await all('open fixes', (from, to) =>
    supabase
      .from('fixes')
      .select('project_id')
      .eq('workspace_id', workspaceId)
      .in('status', FIX_STATUSES.filter(isOpenFix))
      .order('id')
      .range(from, to),
  );
  const counts = new Map<string, number>();
  for (const { project_id } of rows) counts.set(project_id, (counts.get(project_id) ?? 0) + 1);
  return counts;
}

// The answers behind a count ------------------------------------------------------------------------

/** The answers that cite a site or a page, over the days they were counted in (F5-01, F2-17). */
export interface Citing {
  /** What they cite, as a title says it: "saasreviewhub.com", "“PipeLoop alternatives”". */
  readonly cited: string;
  /** From this day up to, not including, that one (UTC). */
  readonly from: string;
  readonly to: string;
  /** The answers themselves; none when no answer of these days cites it. */
  readonly links: readonly string[];
  /** The tab that shows the count. */
  readonly tab: SourceTab;
}

/** A cited site as the screens write it: a business profile by its name. */
export const siteWords = (site: string): string =>
  site.startsWith('profile:') ? `the business profile “${site.slice('profile:'.length)}”` : site;

/** "saasreviewhub.com/pipeloop-alternatives". */
export const shortUrl = (url: string): string =>
  url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');

/** A page as a sentence names it: by its title, or by its address. */
export const pageWords = ({ title, site, url }: Pick<SourcePageRow, 'title' | 'site' | 'url'>): string =>
  title === null ? shortUrl(url) : `“${ownTitle(title, site)}”`;

/**
 * The answers behind the count of a cited site or page; null before the project's first count. What is
 * not counted any more has none, which the list says.
 */
export async function fetchCiting(
  supabase: AppSupabase,
  projectId: string,
  { site, source }: { readonly site: string | null; readonly source: string | null },
): Promise<Citing | null> {
  const snapshot = await fetchSnapshot(supabase, projectId);
  if (!snapshot) return null;
  const days = { from: snapshot.window_from, to: snapshot.window_to };
  if (source !== null) {
    const { data, error } = await supabase
      .from('source_pages')
      .select('url, title, site, class, link_ids')
      .eq('project_id', projectId)
      .eq('id', source)
      .maybeSingle();
    if (error) throw new Error(`Could not read a cited page: ${error.message}`);
    return data
      ? { ...days, cited: pageWords(data), links: data.link_ids, tab: data.class === 'own' ? 'own' : 'gaps' }
      : { ...days, cited: 'this page', links: [], tab: 'gaps' };
  }
  const { data, error } = await supabase
    .from('cited_sites')
    .select('link_ids')
    .eq('project_id', projectId)
    .eq('site', site ?? '')
    .maybeSingle();
  if (error) throw new Error(`Could not read a cited site: ${error.message}`);
  return { ...days, cited: siteWords(site ?? ''), links: data?.link_ids ?? [], tab: 'sites' };
}
