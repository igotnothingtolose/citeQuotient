import { formatDate } from '../format';
import type { AuditLogRow, MemberRole } from '../supabase/database';
import { ROLE_LABELS } from './roles';

/**
 * The audit log in words (SP-32), for the Settings page: who did what, newest first. The log keeps
 * ids, not names, so entries outlive the people they mention; names come from the current team.
 */

export type AuditEntry = Pick<
  AuditLogRow,
  'id' | 'actor_id' | 'action' | 'entity_id' | 'details' | 'created_at'
>;

const roleLabel = (value: unknown): string =>
  typeof value === 'string' && value in ROLE_LABELS ? ROLE_LABELS[value as MemberRole] : 'a role';

const textOf = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value !== '' ? value : fallback;

/** "Asha Rao invited ravi@example.com as Member", given each current member's name by id. */
export function describeAuditEntry(entry: AuditEntry, names: ReadonlyMap<string, string>): string {
  const actor = entry.actor_id ? (names.get(entry.actor_id) ?? 'Someone no longer here') : 'The system';
  const target = entry.entity_id ? (names.get(entry.entity_id) ?? 'someone no longer here') : 'someone';
  const self = entry.actor_id !== null && entry.actor_id === entry.entity_id;
  const details = entry.details;
  const email = textOf(details.email, 'an address');
  switch (entry.action) {
    case 'workspace.created':
      return `${actor} created the workspace`;
    case 'member.added':
      return self
        ? `${actor} joined as ${roleLabel(details.role)}`
        : `${actor} added ${target} as ${roleLabel(details.role)}`;
    case 'member.role_changed':
      return `${actor} changed ${target}’s role from ${roleLabel(details.from)} to ${roleLabel(details.to)}`;
    case 'member.status_changed':
      return `${actor} changed ${target}’s status from ${textOf(details.from, '?')} to ${textOf(details.to, '?')}`;
    case 'member.removed':
      return self ? `${actor} left the workspace` : `${actor} removed ${target}`;
    case 'invite.sent':
      return `${actor} invited ${email} as ${roleLabel(details.role)}`;
    case 'invite.resent':
      return `${actor} sent a new invite link to ${email}`;
    case 'invite.accepted':
      return `${actor} accepted the invite sent to ${email}`;
    case 'invite.cancelled':
      return `${actor} cancelled the invite to ${email}`;
    case 'workspace.deletion_requested':
      return typeof details.scheduled_for === 'string'
        ? `${actor} asked to delete the workspace on ${formatDate(details.scheduled_for)}`
        : `${actor} asked to delete the workspace`;
    case 'workspace.deletion_cancelled':
      return `${actor} cancelled the workspace’s deletion`;
    case 'plan.chosen': {
      const ends = typeof details.ends_at === 'string' ? `, ending ${formatDate(details.ends_at)}` : '';
      const plan = textOf(details.plan_name, 'new');
      return details.plan === 'trial'
        ? `${actor} started the ${plan}${ends}`
        : `${actor} chose the ${plan} plan${ends}`;
    }
    default:
      return `${actor}: ${entry.action}`;
  }
}
