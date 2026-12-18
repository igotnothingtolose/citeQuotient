import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { AuditRow } from '../supabase/database';
import { createClient, type AppSupabase } from '../supabase/server';
import { isUuid } from '../workspaces/ids';
import type { PlanUsage } from '../workspaces/plans';
import type { WorkspaceSummary } from '../workspaces/access';
import type { AuditListItem } from './list';

/*
 * A workspace's audits (step 10), read with the person's own session: row-level security keeps them
 * to its members, and the cost stays the founders'.
 */

/** How many the list shows; older ones keep their own addresses. */
export const AUDITS_LISTED = 200;

/** The newest audits, without their reports. */
export async function fetchAudits(supabase: AppSupabase, workspaceId: string): Promise<AuditListItem[]> {
  const { data, error } = await supabase
    .from('audits')
    .select(
      'id, created_at, domain, brand_name, category, market, language, question_count, run_at_once, state, started_at, published_at, answers_requested, answers_returned, link_expires_at, link_views, tracked_project_id',
    )
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(AUDITS_LISTED);
  if (error) throw new Error(`Could not read the audits: ${error.message}`);
  return data;
}

/** One audit of this workspace with its report, or null. */
export async function fetchAudit(
  supabase: AppSupabase,
  workspaceId: string,
  auditId: string,
): Promise<AuditRow | null> {
  if (!isUuid(auditId)) return null;
  const { data, error } = await supabase
    .from('audits')
    .select(
      'id, workspace_id, project_id, created_by, created_at, domain, brand_name, category, market, language, rivals, question_count, run_at_once, questions, state, started_at, closed_at, published_at, failed_at, failure, timing, answers_requested, answers_returned, report, branding, link_token, link_expires_at, link_views, last_viewed_at, pdf_state, pdf_bytes, tracked_project_id',
    )
    .eq('workspace_id', workspaceId)
    .eq('id', auditId.toLowerCase())
    .maybeSingle();
  if (error) throw new Error(`Could not read an audit: ${error.message}`);
  return data;
}

/** An audit of this workspace, or a 404; once per request. */
export const requireAudit = cache(async (workspaceId: string, auditId: string): Promise<AuditRow> => {
  const audit = await fetchAudit(await createClient(), workspaceId, auditId);
  if (!audit) notFound();
  return audit;
});

/** Every domain an audit counts as the prospect's own, the one it is named after first. */
export async function fetchAuditDomains(
  supabase: AppSupabase,
  audit: Pick<AuditRow, 'project_id' | 'domain'>,
): Promise<string[]> {
  const { data, error } = await supabase
    .from('project_domains')
    .select('domain')
    .eq('project_id', audit.project_id)
    .order('domain');
  if (error) throw new Error(`Could not read an audit's domains: ${error.message}`);
  return [audit.domain, ...data.map((row) => row.domain).filter((domain) => domain !== audit.domain)];
}

/** Whether a workspace runs audits: agencies do, and a brand whose plan has any (F8-01, S07-03). */
export const runsAudits = (
  workspace: Pick<WorkspaceSummary, 'type'>,
  usage: Pick<PlanUsage, 'planId' | 'limits'>,
): boolean => workspace.type === 'agency' || (usage.planId !== null && usage.limits.audits !== 0);

/** A plan that holds no project, such as Free, is for audits alone. */
export const auditsOnly = (usage: Pick<PlanUsage, 'planId' | 'limits'>): boolean =>
  usage.planId !== null && usage.limits.projects === 0;

/** A brand on a plan without audits still opens the ones it ran before, in its trial. */
export async function hasAudits(supabase: AppSupabase, workspaceId: string): Promise<boolean> {
  const { data, error } = await supabase.from('audits').select('id').eq('workspace_id', workspaceId).limit(1);
  if (error) throw new Error(`Could not read the audits: ${error.message}`);
  return data.length > 0;
}
