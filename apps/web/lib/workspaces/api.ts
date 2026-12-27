import type { MemberRole } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { fetchMyWorkspaces, type WorkspaceSummary } from './access';
import { fetchTeam } from './flows';
import { isUuid } from './ids';
import { canManageBilling, canManageTeam } from './roles';

/**
 * The API behind the Team and Billing pages (step 03 testing instruction 3): signed out is 401; a
 * workspace that is not the caller's, or does not exist, is 404 alike; a role below the page's is
 * 403. Answers are never cached.
 */

export interface Caller {
  readonly supabase: AppSupabase;
  /** Null when there is no valid session. */
  readonly userId: string | null;
}

const NO_STORE = { 'Cache-Control': 'private, no-store' };

export function json(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

export async function workspaceFor(
  caller: Caller,
  workspaceId: string,
  allowed: (role: MemberRole) => boolean,
): Promise<WorkspaceSummary | Response> {
  if (!caller.userId) return json(401, { error: 'not_signed_in' });
  if (!isUuid(workspaceId)) return json(404, { error: 'not_found' });
  let workspaces: WorkspaceSummary[];
  try {
    workspaces = await fetchMyWorkspaces(caller.supabase, caller.userId);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Reading workspaces failed');
    return json(500, { error: 'unavailable' });
  }
  const workspace = workspaces.find((candidate) => candidate.id === workspaceId.toLowerCase());
  if (!workspace) return json(404, { error: 'not_found' });
  if (!allowed(workspace.role)) return json(403, { error: 'forbidden' });
  return workspace;
}

/** GET /api/workspaces/:id/members: the team and pending invites, for Owners and Admins. */
export async function membersResponse(caller: Caller, workspaceId: string): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, canManageTeam);
  if (workspace instanceof Response) return workspace;
  const result = await fetchTeam(caller.supabase, workspace.id);
  if (!result.ok) return json(500, { error: 'unavailable' });
  return json(200, {
    workspace: { id: workspace.id, name: workspace.name },
    members: result.team.members.map((member) => ({
      user_id: member.user_id,
      email: member.email,
      name: member.full_name,
      role: member.role,
      status: member.status,
      joined_at: member.joined_at,
      last_sign_in_at: member.last_sign_in_at,
    })),
    invites: result.team.invites.map((invite) => ({
      id: invite.id,
      email: invite.email,
      role: invite.role,
      sent_at: invite.created_at,
      expires_at: invite.expires_at,
    })),
  });
}

/** GET /api/workspaces/:id/billing: the Owner's billing summary, with the plan and the invoices (step 15). */
export async function billingResponse(caller: Caller, workspaceId: string): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, canManageBilling);
  if (workspace instanceof Response) return workspace;
  const [subscription, invoices] = await Promise.all([
    caller.supabase
      .from('subscriptions')
      .select(
        'plan_id, status, currency, interval, price_minor, period_start, period_end, cancel_at_period_end',
      )
      .eq('workspace_id', workspace.id)
      .maybeSingle(),
    caller.supabase
      .from('invoices')
      .select('id, number, issued_on, currency, total_minor')
      .eq('workspace_id', workspace.id)
      .order('issued_on', { ascending: false })
      .order('number', { ascending: false }),
  ]);
  const error = subscription.error ?? invoices.error;
  if (error) {
    console.error('Reading a workspace’s billing failed:', error.message);
    return json(500, { error: 'unavailable' });
  }
  return json(200, {
    workspace: { id: workspace.id, name: workspace.name },
    billing_country: workspace.billingCountry,
    plan: workspace.planId,
    status: workspace.status,
    deletion_scheduled_for: workspace.deletionScheduledFor,
    subscription: subscription.data,
    invoices: invoices.data ?? [],
  });
}
