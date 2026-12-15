import type { MemberRole } from '../supabase/database';

/**
 * Section 4.3's role matrix as the screens apply it (decision S03-03). The screens only hide what a
 * role cannot do; the database refuses it either way, through row-level security and its functions.
 */

export const ROLE_LABELS: Readonly<Record<MemberRole, string>> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
};

/** What each role may do, in the prototype's words (its Team page). */
export const ROLE_DESCRIPTIONS: Readonly<Record<MemberRole, string>> = {
  owner: 'Everything, including billing, plan changes and cancelling. One per workspace.',
  admin: 'Everything except billing: projects, prompts, reports, branding, alerts and team.',
  member:
    'Works in client projects: prompts, answers, fixes and reports. Can’t change branding, billing or the team.',
};

/** Nobody is invited or promoted to Owner: ownership moves with billing, later (S03-03). */
export const ASSIGNABLE_ROLES = ['member', 'admin'] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export function isAssignableRole(value: unknown): value is AssignableRole {
  return value === 'member' || value === 'admin';
}

/** Invite people, change roles, remove people, read the team and the audit log. */
export const canManageTeam = (role: MemberRole): boolean => role === 'owner' || role === 'admin';

/** Billing, plan changes, cancelling, and deleting the workspace. */
export const canManageBilling = (role: MemberRole): boolean => role === 'owner';

export const canDeleteWorkspace = (role: MemberRole): boolean => role === 'owner';
