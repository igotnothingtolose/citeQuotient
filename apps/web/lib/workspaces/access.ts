import { notFound } from 'next/navigation';
import { cache } from 'react';
import { requireConsentedUser, requireUser, type SessionUser } from '../auth/session';
import type { MemberRole, WorkspaceStatus, WorkspaceType } from '../supabase/database';
import { createClient, type AppSupabase } from '../supabase/server';
import { ahead } from './ahead';
import { isUuid } from './ids';

/**
 * Which workspaces the signed-in person belongs to, and with which role (SP-03, SP-04). Read with
 * their own session, so row-level security decides: a workspace they are not an active member of
 * never appears (SP-05).
 */

export interface WorkspaceSummary {
  readonly id: string;
  readonly type: WorkspaceType;
  readonly name: string;
  readonly status: WorkspaceStatus;
  readonly billingCountry: string;
  readonly planId: string | null;
  readonly deletionScheduledFor: string | null;
  readonly createdAt: string;
  readonly role: MemberRole;
}

export async function fetchMyWorkspaces(supabase: AppSupabase, userId: string): Promise<WorkspaceSummary[]> {
  const [memberships, workspaces] = await Promise.all([
    supabase.from('members').select('workspace_id, role, status').eq('user_id', userId),
    supabase
      .from('workspaces')
      .select('id, type, name, status, billing_country, plan_id, deletion_scheduled_for, created_at')
      .order('created_at'),
  ]);
  if (memberships.error) throw new Error(`Could not read memberships: ${memberships.error.message}`);
  if (workspaces.error) throw new Error(`Could not read workspaces: ${workspaces.error.message}`);
  return workspaces.data.flatMap((workspace) => {
    const membership = memberships.data.find(
      (row) => row.workspace_id === workspace.id && row.status === 'active',
    );
    if (!membership) return [];
    return [
      {
        id: workspace.id,
        type: workspace.type,
        name: workspace.name,
        status: workspace.status,
        billingCountry: workspace.billing_country,
        planId: workspace.plan_id,
        deletionScheduledFor: workspace.deletion_scheduled_for,
        createdAt: workspace.created_at,
        role: membership.role,
      },
    ];
  });
}

/** Once per request, however many layouts and pages ask. */
export const listMyWorkspaces = cache(async (userId: string) =>
  fetchMyWorkspaces(await createClient(), userId),
);

/** Where the home page sends someone: the workspace they last chose, else their first one. */
export function homePath(workspaces: readonly WorkspaceSummary[], remembered: string | null): string {
  const workspace = workspaces.find((candidate) => candidate.id === remembered) ?? workspaces[0];
  return workspace ? `/w/${workspace.id}` : '/workspaces/new';
}

export interface WorkspaceContext {
  readonly user: SessionUser;
  readonly workspace: WorkspaceSummary;
  readonly workspaces: readonly WorkspaceSummary[];
}

/**
 * The workspace a page belongs to, for a signed-in person who has agreed to the current terms. A
 * workspace they are not in is a 404, exactly like one that does not exist. Their consent and their
 * workspaces are read together; who has not agreed still goes to the consent page first.
 */
export async function requireWorkspace(workspaceId: string, path: string): Promise<WorkspaceContext> {
  const { id } = await requireUser(path);
  const mine = ahead(() => listMyWorkspaces(id));
  const user = await requireConsentedUser(path);
  if (!isUuid(workspaceId)) notFound();
  const workspaces = await mine;
  const workspace = workspaces.find((candidate) => candidate.id === workspaceId.toLowerCase());
  if (!workspace) notFound();
  return { user, workspace, workspaces };
}
