import { FIX_STATUS_LABELS, VIEW_SECTION_LABELS, type FixStatus, type ViewSection } from '@cq/core';
import { PRODUCT } from '@cq/ui';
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

const fixStatus = (value: unknown): string =>
  typeof value === 'string' && value in FIX_STATUS_LABELS ? FIX_STATUS_LABELS[value as FixStatus] : '?';

/** "Weekly trend, Prompt table": what a client view link was set to show. */
const viewSections = (value: unknown): string =>
  Array.isArray(value)
    ? value
        .filter((each): each is ViewSection => typeof each === 'string' && each in VIEW_SECTION_LABELS)
        .map((each) => VIEW_SECTION_LABELS[each])
        .join(', ')
    : '?';

/** Who the founders' changes from /admin read as (step 07 section 4.6). */
export const OUR_TEAM = `The ${PRODUCT.name} team`;

/** The founders' changes from /admin: pilots set up, plans changed by hand, trials extended. */
const FOUNDER_ACTIONS: ReadonlySet<string> = new Set([
  'pilot.created',
  'plan.set_by_founders',
  'plan.extended',
]);

/**
 * The names the log is told with: the current team's, and our team's for whoever made one of the
 * founders' changes, so a pilot's "added Priya Shah as Owner" reads as ours, not a stranger's.
 */
export function auditNames(
  entries: readonly AuditEntry[],
  team: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const names = new Map(team);
  for (const entry of entries) {
    if (entry.actor_id && FOUNDER_ACTIONS.has(entry.action) && !names.has(entry.actor_id)) {
      names.set(entry.actor_id, OUR_TEAM);
    }
  }
  return names;
}

/** "the 14-day trial" or "the Agency Starter plan". */
const planWords = (details: AuditEntry['details']): string =>
  details.plan === 'trial'
    ? `the ${textOf(details.plan_name, 'trial')}`
    : `the ${textOf(details.plan_name, 'new')} plan`;

const endingOf = (details: AuditEntry['details']): string =>
  typeof details.ends_at === 'string' ? `, ending ${formatDate(details.ends_at)}` : '';

/**
 * "Asha Rao invited ravi@example.com as Member", given each current member's name by id, and each
 * client project's.
 */
export function describeAuditEntry(entry: AuditEntry, names: ReadonlyMap<string, string>): string {
  const actor = entry.actor_id ? (names.get(entry.actor_id) ?? 'Someone no longer here') : 'The system';
  const target = entry.entity_id ? (names.get(entry.entity_id) ?? 'someone no longer here') : 'someone';
  const self = entry.actor_id !== null && entry.actor_id === entry.entity_id;
  const details = entry.details;
  const email = textOf(details.email, 'an address');
  const client = (entry.entity_id && names.get(entry.entity_id)) || 'an archived client';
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
    case 'pilot.created':
      return `${OUR_TEAM} set up the workspace on ${planWords(details)}${endingOf(details)}`;
    case 'plan.set_by_founders': {
      const limits =
        details.custom_limits && typeof details.custom_limits === 'object' ? ', with its own limits' : '';
      return `${OUR_TEAM} moved the workspace to ${planWords(details)}${endingOf(details)}${limits}`;
    }
    case 'plan.extended':
      return typeof details.ends_at === 'string'
        ? `${OUR_TEAM} extended ${planWords(details)} to ${formatDate(details.ends_at)}`
        : `${OUR_TEAM} extended ${planWords(details)}`;
    // Step 08: re-marking by the client's names, by whoever changed them or by the scheduler.
    case 'prompt.marked_branded':
      return `${entry.actor_id ? actor : 'The scheduler'} marked “${textOf(details.text, 'a prompt')}” as branded: it names the client, so it is reported apart`;
    case 'prompt.marked_not_branded':
      return `${entry.actor_id ? actor : 'The scheduler'} marked “${textOf(details.text, 'a prompt')}” as not branded: it counts toward the headline numbers`;
    // Step 12: the fix list, and a person's word that a page names the client.
    case 'fix.created':
      return `${actor} added a fix: ${textOf(details.title, 'untitled')}`;
    case 'fix.status_changed': {
      const unproven = details.to === 'won' && details.evidence !== true;
      const note = typeof details.note === 'string' && details.note !== '' ? `. Note: “${details.note}”` : '';
      return `${actor} moved a fix from ${fixStatus(details.from)} to ${fixStatus(details.to)}${unproven ? ' without before-and-after evidence' : ''}: ${textOf(details.title, 'untitled')}${note}`;
    }
    case 'page.marked_names_client':
      return `${actor} marked that ${textOf(details.url, 'a cited page')} names the client`;
    case 'page.mark_removed':
      return `${actor} took back the mark that ${textOf(details.url, 'a cited page')} names the client`;
    // Step 13: the live client view.
    case 'view.link_issued':
      return `${actor} created the client view link of ${client}`;
    case 'view.link_reissued':
      return `${actor} revoked the client view link of ${client} and issued a new one`;
    case 'view.sections_changed':
      return `${actor} chose what the client view of ${client} shows: ${viewSections(details.sections)}`;
    case 'view.passcode_set':
      return `${actor} set a passcode on the client view of ${client}`;
    case 'view.passcode_removed':
      return `${actor} took the passcode off the client view of ${client}`;
    default:
      return `${actor}: ${entry.action}`;
  }
}
