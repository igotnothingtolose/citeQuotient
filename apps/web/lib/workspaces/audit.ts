import { plural } from '@cq/audit';
import { dayOf, lastDayOf, longDay } from '@cq/billing';
import {
  ALERT_RULE_LABELS,
  FIX_STATUS_LABELS,
  METRIC_LABELS,
  REPORT_COMMENT_PLACES,
  REPORT_KINDS,
  REPORT_KIND_LABELS,
  SEND_DAYS_OF,
  SEND_DAY_LABELS,
  SWITCHED_RULES,
  VIEW_SECTION_LABELS,
  type FixStatus,
  type ReportKind,
  type ViewSection,
} from '@cq/core';
import { reportTitle } from '@cq/reports';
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

const reportKind = (details: AuditEntry['details']): ReportKind | undefined =>
  REPORT_KINDS.find((kind) => kind === details.kind);

/** "monthly report", "weekly summary". */
const reportKindWords = (details: AuditEntry['details']): string => {
  const kind = reportKind(details);
  return kind ? REPORT_KIND_LABELS[kind].toLowerCase() : 'reports';
};

/** "“November 2026 report”": the report of a period, by its first day. */
const reportWords = (details: AuditEntry['details']): string => {
  const kind = reportKind(details);
  return kind && typeof details.from === 'string'
    ? `“${reportTitle({ kind, from: details.from })}”`
    : 'a report';
};

/** "1st of each month, held for approval": how a schedule was set. */
const scheduleWords = (details: AuditEntry['details']): string => {
  const kind = reportKind(details);
  const day = kind && SEND_DAYS_OF[kind].find((each) => each === details.send_on);
  return `${day ? SEND_DAY_LABELS[day] : '?'}, ${details.hold === false ? 'without approval' : 'held for approval'}`;
};

/** "average position", or the report as a whole: where a comment stands. */
const commentPlace = (value: unknown): string => {
  const place = REPORT_COMMENT_PLACES.find((each) => each === value);
  return !place || place === 'report' ? 'the whole report' : METRIC_LABELS[place].toLowerCase();
};

/** "“Wrong fact”": one of the alert rules. */
const alertRule = (value: unknown): string => {
  const rule = SWITCHED_RULES.find((each) => each === value);
  return rule ? `“${ALERT_RULE_LABELS[rule]}”` : 'some';
};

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

const byYear = (details: AuditEntry['details']): string =>
  details.interval === 'year' ? ', paid by the year' : '';

/** The last day of a plan that ends at a moment: "20 Dec 2026" for one that ends as the 21st begins. */
const lastDayWords = (end: string): string => longDay(lastDayOf({ end: new Date(end) }));

const endingOf = (details: AuditEntry['details']): string =>
  typeof details.ends_at === 'string' ? `, ending ${formatDate(details.ends_at)}` : '';

/** "3 paused and 2 moved to the weekly schedule; their history is kept". */
function fittedWords(details: AuditEntry['details']): string {
  const many = (value: unknown) => (Array.isArray(value) ? value.length : 0);
  const [paused, weekly] = [many(details.paused), many(details.made_weekly)];
  // Step 15: a project that is left without a prompt that runs is paused with them.
  const projects = many(details.projects_paused);
  const withThem = projects > 0 ? `, and with them ${plural(projects, 'project')} that had no others` : '';
  return `${[
    ...(paused > 0 ? [`${plural(paused, 'prompt')} paused${withThem}`] : []),
    ...(weekly > 0 ? [`${plural(weekly, 'prompt')} moved to the weekly schedule`] : []),
  ].join(' and ')}; the history is kept`;
}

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
  /** Somebody an entry about a project is about: the entry's own id is the project's. */
  const member = typeof details.user_id === 'string' ? details.user_id : null;
  const themself = member !== null && member === entry.actor_id;
  const who = (member && names.get(member)) ?? 'someone no longer here';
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
    // Step 15 (F8-13).
    case 'workspace.export_requested':
      return `${actor} asked for a copy of the workspace’s data`;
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
    // Step 15: billing, which is the Owner's (FD-15).
    case 'billing_details.saved':
      return `${actor} saved the billing details`;
    case 'billing_details.gstin_checked':
      return `${OUR_TEAM} looked the GSTIN up on the GST portal: it is ${details.status === 'active' ? 'active' : 'not active'}`;
    case 'subscription.currency_set':
      return `${OUR_TEAM} set the currency of its plans to ${textOf(details.currency, 'another one')}`;
    case 'subscription.change_scheduled': {
      const on = typeof details.on === 'string' ? ` from ${longDay(dayOf(new Date(details.on)))}` : '';
      return `${actor} chose ${planWords(details)}${on}${byYear(details)}`;
    }
    case 'subscription.change_dropped':
      return `${actor} chose to stay on ${planWords(details)}`;
    case 'subscription.cancelled': {
      // With the money for the next period given back: our doing, not the Owner's.
      const by = details.refunded === true ? OUR_TEAM : actor;
      return typeof details.access_until === 'string'
        ? `${by} cancelled the plan; its last day is ${lastDayWords(details.access_until)}`
        : `${by} cancelled the plan`;
    }
    case 'subscription.kept':
      return `${actor} kept the plan after cancelling it`;
    // What a payment did. A renewal has no actor when a saved method or a link of ours paid for it.
    case 'subscription.started':
      return `${actor} started ${planWords(details)}${byYear(details)}`;
    case 'subscription.upgraded':
      return `${actor} upgraded to ${planWords(details)}${byYear(details)}`;
    case 'subscription.renewed': {
      const until =
        typeof details.until === 'string' ? `, paid until ${lastDayWords(details.until)}` : ', paid';
      return entry.actor_id
        ? `${actor} renewed ${planWords(details)}${until}`
        : `Renewal of ${planWords(details)}${until}`;
    }
    case 'subscription.changed':
      return `The workspace moved to ${planWords(details)} at its renewal${byYear(details)}`;
    case 'subscription.method_changed':
      return `${actor} changed how the renewals are paid`;
    case 'invoice.issued':
      return `Invoice ${textOf(details.number, 'for a payment')} was issued`;
    case 'payment.refunded':
      return typeof details.invoice === 'string'
        ? `${OUR_TEAM} gave back money paid on invoice ${details.invoice}`
        : `${OUR_TEAM} gave back a payment`;
    case 'credit_note.issued':
      return `Credit note ${textOf(details.number, '')} was issued for invoice ${textOf(details.invoice, '')}`;
    case 'subscription.payment_failed':
      return `The renewal of ${planWords(details)} was not paid`;
    // What time did (section 4.8, and the end of a founding price in 4.5).
    case 'subscription.paused':
      return `Tracking paused: the renewal of ${planWords(details)} was still not paid`;
    case 'subscription.ended':
      return `The workspace’s time on ${planWords(details)} ended`;
    case 'subscription.founding_ends': {
      const on = typeof details.on === 'string' ? ` from ${longDay(dayOf(new Date(details.on)))}` : ' next';
      return `The founding price of ${planWords(details)} ends: the list price counts${on}`;
    }
    // Step 08, for step 15's move to a smaller plan at the renewal (F8-13).
    case 'plan.prompts_fitted':
      return `The prompts were fitted to the new plan: ${fittedWords(details)}`;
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
    // Step 13: client reports. The log keeps a report's id, and the page knows whose each is.
    case 'report.schedule_changed':
      return details.enabled === false
        ? `${actor} turned off the ${reportKindWords(details)} of ${client}`
        : `${actor} set the ${reportKindWords(details)} of ${client}: ${scheduleWords(details)}`;
    case 'report.recipient_added':
      return `${actor} added ${email} to the reports of ${client}`;
    case 'report.recipient_removed':
      return `${actor} took ${email} off the reports of ${client}`;
    case 'report.recipient_resumed':
      return `${actor} started sending the reports of ${client} to ${email} again`;
    case 'report.requested':
      return `${actor} asked for ${reportWords(details)} of ${client}`;
    case 'report.approved':
      return `${actor} approved ${reportWords(details)} of ${client}`;
    case 'report.discarded':
      return `${actor} discarded the draft of ${reportWords(details)} of ${client}`;
    case 'report.commented':
      return typeof details.comment === 'string'
        ? `${actor} commented on ${commentPlace(details.place)} in ${reportWords(details)} of ${client}: “${details.comment}”`
        : `${actor} took back the comment on ${commentPlace(details.place)} in ${reportWords(details)} of ${client}`;
    case 'report.sent_again':
      return `${actor} sent ${reportWords(details)} of ${client} again${typeof details.recipients === 'number' ? `, to ${plural(details.recipients, 'recipient')}` : ''}`;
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
    // Step 14: how a project's alerts are watched for and told.
    case 'alerts.rule_changed':
      return `${actor} turned ${details.on === false ? 'off' : 'on'} ${alertRule(details.rule)} alerts for ${client}`;
    case 'alerts.quiet_hours_changed':
      return typeof details.from === 'number'
        ? `${actor} set quiet hours for the alerts of ${client}, from ${String(details.from).padStart(2, '0')}:00`
        : `${actor} turned off quiet hours for the alerts of ${client}`;
    case 'alerts.recipient_added':
      return themself
        ? `${actor} joined the list for the alerts of ${client}`
        : `${actor} put ${who} on the list for the alerts of ${client}`;
    case 'alerts.recipient_removed':
      return themself
        ? `${actor} left the list for the alerts of ${client}`
        : `${actor} took ${who} off the list for the alerts of ${client}`;
    case 'alerts.channel_changed':
      return typeof details.channel === 'string'
        ? `${actor} chose Slack #${details.channel} for the alerts of ${client}`
        : `${actor} turned off Slack for the alerts of ${client}`;
    case 'alerts.muted':
      return `${actor} muted the alerts of ${client}${typeof details.until === 'string' ? ` until ${formatDate(details.until)}` : ''}`;
    case 'alerts.unmuted':
      return `${actor} ended the mute on the alerts of ${client}`;
    case 'slack.connected':
      return `${actor} connected Slack: ${textOf(details.team, 'a workspace without a name')}`;
    case 'slack.disconnected':
      return `${actor} disconnected Slack: ${textOf(details.team, 'a workspace without a name')}`;
    default:
      return `${actor}: ${entry.action}`;
  }
}
