import { FIX_DUE_DAYS } from '@cq/core';
import { gapFix, sentenceName } from '@cq/source-gaps/words';
import type { FixTargetArg, PromptRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { clientOf, fetchTrackedBrands } from '../workspaces/aliases';
import { refused, type Done, type Failure } from '../workspaces/flows';
import { isUuid } from '../workspaces/ids';
import { WORKSPACE_MESSAGES } from '../workspaces/messages';
import { fetchPromptVersions, promptHistories } from '../workspaces/projects';

/*
 * What a person can do on the Sources screen (step 12; F5-05, F5-07, F5-09): turn a page into a fix,
 * say that it names the client, and have a page or the site checked again. The database holds the rules
 * and the worker does the reading, so each of these files a request with the person's own session (SP-05).
 */

/**
 * The questions a page is cited for, as a fix targets them: each under the version asked now, without
 * the paused ones and without those that name the client, which no headline counts (F2-04).
 */
export function targetsOf(promptIds: readonly string[], versions: readonly PromptRow[]): FixTargetArg[] {
  const wanted = new Set(promptIds);
  return promptHistories(versions)
    .filter(
      ({ current, versions: all }) =>
        current.status === 'active' && !current.is_branded && all.some(({ id }) => wanted.has(id)),
    )
    .map(({ current }) => ({ prompt_id: current.id, engines: null }));
}

/** The day a new fix is due when nobody says another: in two weeks (UTC). */
export const dueByDefault = (now: Date): string =>
  new Date(now.getTime() + FIX_DUE_DAYS * 86_400_000).toISOString().slice(0, 10);

/** "Create fix" on a page that lists rivals: its type, title, page and questions follow from the page. */
export async function createFixForPage(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; pageId: unknown },
  now: Date,
): Promise<Done<{ id: string }> | Failure> {
  const { projectId, pageId } = input;
  if (!isUuid(projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  if (!isUuid(pageId)) return { ok: false, error: WORKSPACE_MESSAGES.pageGone };
  const [found, brands, versions] = await Promise.all([
    supabase
      .from('source_pages')
      .select('url, title, site, class, subtype, page_kind, prompt_ids')
      .eq('project_id', projectId)
      .eq('id', pageId)
      .maybeSingle(),
    fetchTrackedBrands(supabase, workspaceId, projectId),
    fetchPromptVersions(supabase, projectId),
  ]);
  if (found.error) return refused(found.error, 'Creating a fix');
  const page = found.data;
  const client = clientOf(brands);
  if (!client) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  if (!page) return { ok: false, error: WORKSPACE_MESSAGES.pageGone };
  const { type, title } = gapFix(
    page,
    sentenceName(
      client.name,
      client.aliases.map(({ alias }) => alias),
    ),
  );
  const { data, error } = await supabase.rpc('create_fix', {
    p_project_id: projectId,
    p_type: type,
    p_title: title,
    p_targets: targetsOf(page.prompt_ids, versions),
    p_page_id: pageId,
    p_due_on: dueByDefault(now),
  });
  if (error) return refused(error, 'Creating a fix');
  return { ok: true, id: data };
}

/** A person's word that a page names the client after all, or taking that back (F5-05, S12-10). */
export async function markNamesUs(
  supabase: AppSupabase,
  pageId: unknown,
  names: boolean,
): Promise<Done | Failure> {
  if (!isUuid(pageId)) return { ok: false, error: WORKSPACE_MESSAGES.pageGone };
  const { error } = await supabase.rpc('mark_page_names_us', { p_page_id: pageId, p_names: names });
  return error ? refused(error, 'Marking a page') : { ok: true };
}

/** Has a page read again now, afresh (F5-05, F5-14). */
export async function askForPageCheck(supabase: AppSupabase, pageId: unknown): Promise<Done | Failure> {
  if (!isUuid(pageId)) return { ok: false, error: WORKSPACE_MESSAGES.pageGone };
  const { error } = await supabase.rpc('request_page_check', { p_page_id: pageId });
  return error ? refused(error, 'Asking for a page check') : { ok: true };
}

/** Has the client's own site checked now, not on the 1st (F5-07). */
export async function askForSiteCheck(supabase: AppSupabase, projectId: unknown): Promise<Done | Failure> {
  if (!isUuid(projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const { error } = await supabase.rpc('request_site_check', { p_project_id: projectId });
  return error ? refused(error, 'Asking for a site check') : { ok: true };
}
