import { agencyPath } from '@cq/core';
import { randomInt } from 'node:crypto';
import { text } from '../auth/input';
import type { ClientLinkRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import type { WorkspaceSummary } from '../workspaces/access';
import { fetchBranding } from '../workspaces/branding';
import { refused, type Done, type Failure } from '../workspaces/flows';
import { isUuid } from '../workspaces/ids';
import { WORKSPACE_MESSAGES } from '../workspaces/messages';
import { fetchPlanUsage } from '../workspaces/plans';

/*
 * The members' side of the live client view (step 13 section 4.7; F6-12): each project's one link, what
 * it shows, its passcode, and a new link in place of the old. The database makes the token, keeps the
 * passcode scrambled and checks every change with the person's own session (SP-05).
 */

export type ViewLink = Pick<
  ClientLinkRow,
  'id' | 'token' | 'agency_path' | 'sections' | 'has_passcode' | 'views' | 'last_viewed_at' | 'created_at'
>;

const fail = (error: string): Failure => ({ ok: false, error });

const liveLink = (supabase: AppSupabase, projectId: string) =>
  supabase
    .from('client_links')
    .select('id, token, agency_path, sections, has_passcode, views, last_viewed_at, created_at')
    .eq('project_id', projectId)
    .eq('kind', 'view')
    .is('revoked_at', null)
    .maybeSingle();

/** The project's live link; null until somebody creates it. */
export async function fetchViewLink(supabase: AppSupabase, projectId: string): Promise<ViewLink | null> {
  const { data, error } = await liveLink(supabase, projectId);
  if (error) throw new Error(`Could not read the client view link: ${error.message}`);
  return data;
}

/** The name a client knows the workspace by: the one its reports carry, or its own on our plans. */
export async function shownName(
  supabase: AppSupabase,
  workspace: Pick<WorkspaceSummary, 'id' | 'name'>,
): Promise<{ readonly name: string; readonly whiteLabel: boolean }> {
  const [{ whiteLabel }, branding] = await Promise.all([
    fetchPlanUsage(supabase, workspace.id),
    fetchBranding(supabase, workspace.id),
  ]);
  return { whiteLabel, name: (whiteLabel ? branding?.display_name : null) ?? workspace.name };
}

/** A new link for the project in place of the one this person saw, if there was one; that one stops at once. */
export async function issueViewLink(
  supabase: AppSupabase,
  workspace: Pick<WorkspaceSummary, 'id' | 'name'>,
  projectId: unknown,
  replaces: unknown,
): Promise<Done | Failure> {
  const context = 'Issuing a client view link';
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const now = await liveLink(supabase, projectId);
  if (now.error) return refused(now.error, context);
  // One a colleague has made since may be with the client already: it is never revoked unseen.
  if ((now.data?.id ?? '') !== text(replaces)) return fail(WORKSPACE_MESSAGES.viewRevoked);
  const { name } = await shownName(supabase, workspace);
  const { error } = await supabase.rpc('issue_view_link', {
    p_project_id: projectId,
    p_agency_path: agencyPath(name),
  });
  return error ? refused(error, context) : { ok: true };
}

/** What the link shows from now on, as the page's boxes are ticked. */
export async function setViewSections(
  supabase: AppSupabase,
  linkId: unknown,
  sections: readonly unknown[],
): Promise<Done | Failure> {
  if (!isUuid(linkId)) return fail(WORKSPACE_MESSAGES.viewRevoked);
  const { error } = await supabase.rpc('set_view_sections', {
    p_link_id: linkId,
    p_sections: sections.map(text),
  });
  return error ? refused(error, 'Choosing a client view’s sections') : { ok: true };
}

/** A passcode easy to read out: six digits, which ten tries every quarter of an hour do not find. */
export const suggestPasscode = (): string => String(randomInt(1_000_000)).padStart(6, '0');

/**
 * Sets the link's passcode, or takes it off for null. The spaces around it are left out, as they are
 * when a visitor types it. Gives it back: this is the one moment anybody can read it.
 */
export async function setViewPasscode(
  supabase: AppSupabase,
  linkId: unknown,
  typed: string | null,
): Promise<{ readonly ok: true; readonly passcode: string | null } | Failure> {
  if (!isUuid(linkId)) return fail(WORKSPACE_MESSAGES.viewRevoked);
  const passcode = typed === null ? null : typed.trim();
  const { error } = await supabase.rpc('set_view_passcode', { p_link_id: linkId, p_passcode: passcode });
  return error ? refused(error, 'Setting a client view’s passcode') : { ok: true, passcode };
}
