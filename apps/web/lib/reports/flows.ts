import { plural } from '@cq/audit';
import { REPORT_COMMENT_PLACES, REPORT_COMMENT_MAX } from '@cq/core';
import { parseEmail, text } from '../auth/input';
import type { AppSupabase } from '../supabase/server';
import { refused, type DbError, type Done, type Failure } from '../workspaces/flows';
import { isUuid } from '../workspaces/ids';
import { WORKSPACE_MESSAGES } from '../workspaces/messages';
import { PAUSE_WORDS } from './archive';
import { readPeriod } from './schedule';

/*
 * What a person can do on the Reports page (step 13 sections 4.3 and 4.5; F6-06, F6-11, F6-14): set when
 * reports go out and to whom, ask for one, approve it, comment on it, send it again. The database checks
 * each change with the person's own session (SP-05), and the worker does what was asked.
 */

/** What was done, in words for the page. */
type Told = Done<{ readonly notice: string }>;

const fail = (error: string): Failure => ({ ok: false, error });

/** A name or a note as a person types it; null for none. */
const words = (typed: unknown): string | null => text(typed).trim().replace(/\s+/g, ' ') || null;

// The schedule -------------------------------------------------------------------------------------

export async function setSchedule(
  supabase: AppSupabase,
  projectId: unknown,
  schedule: {
    readonly kind: unknown;
    readonly enabled: boolean;
    readonly sendOn: unknown;
    readonly hold: boolean;
  },
): Promise<Done | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const { error } = await supabase.rpc('set_report_schedule', {
    p_project_id: projectId,
    p_kind: text(schedule.kind),
    p_enabled: schedule.enabled,
    p_send_on: text(schedule.sendOn),
    p_hold: schedule.hold,
  });
  return error ? refused(error, 'Setting a report schedule') : { ok: true };
}

// Recipients --------------------------------------------------------------------------------------

/**
 * An address that was taken off leaves no row, and the database says the same of it as of somebody
 * else's. To whoever asks, neither is on the list.
 */
const refusedRecipient = (error: DbError, context: string): Failure =>
  error.hint === 'not_member' ? fail(WORKSPACE_MESSAGES.recipientGone) : refused(error, context);

/** Adds an address. One that bounced or unsubscribed before comes back as it was: paused (F6-14). */
export async function addRecipient(
  supabase: AppSupabase,
  projectId: unknown,
  { email: typed, timeZone }: { readonly email: unknown; readonly timeZone: string },
): Promise<Told | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const email = parseEmail(typed);
  if (!email) return fail(WORKSPACE_MESSAGES.recipientEmail);
  const { data: id, error } = await supabase.rpc('add_report_recipient', {
    p_project_id: projectId,
    p_email: email,
    p_time_zone: timeZone,
  });
  if (error) return refused(error, 'Adding a report recipient');
  const { data: added } = await supabase
    .from('report_recipients')
    .select('paused')
    .eq('id', id)
    .maybeSingle();
  return {
    ok: true,
    notice: added?.paused ? `Added, but paused. ${PAUSE_WORDS[added.paused].text}` : 'Recipient added.',
  };
}

export async function updateRecipient(
  supabase: AppSupabase,
  recipientId: unknown,
  recipient: { readonly name: unknown; readonly note: unknown; readonly timeZone: unknown },
): Promise<Done | Failure> {
  if (!isUuid(recipientId)) return fail(WORKSPACE_MESSAGES.recipientGone);
  const { error } = await supabase.rpc('update_report_recipient', {
    p_recipient_id: recipientId,
    p_name: words(recipient.name),
    p_note: words(recipient.note),
    p_time_zone: text(recipient.timeZone),
  });
  return error ? refusedRecipient(error, 'Changing a report recipient') : { ok: true };
}

/** Takes an address off the list; what was still to go to it does not go. */
export async function removeRecipient(supabase: AppSupabase, recipientId: unknown): Promise<Done | Failure> {
  if (!isUuid(recipientId)) return fail(WORKSPACE_MESSAGES.recipientGone);
  const { error } = await supabase.rpc('remove_report_recipient', { p_recipient_id: recipientId });
  return error ? refusedRecipient(error, 'Removing a report recipient') : { ok: true };
}

/** Tries an address again that bounced, in every project it is in. */
export async function resumeRecipient(supabase: AppSupabase, recipientId: unknown): Promise<Done | Failure> {
  if (!isUuid(recipientId)) return fail(WORKSPACE_MESSAGES.recipientGone);
  const { error } = await supabase.rpc('resume_report_recipient', { p_recipient_id: recipientId });
  return error ? refusedRecipient(error, 'Trying a report recipient again') : { ok: true };
}

// Reports -----------------------------------------------------------------------------------------

/** "Generate now" (F6-06): a draft of one period, which waits for approval whatever the schedule says. */
export async function requestReport(
  supabase: AppSupabase,
  projectId: unknown,
  period: unknown,
): Promise<Done | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const asked = readPeriod(text(period));
  if (!asked) return fail(WORKSPACE_MESSAGES.reportPeriod);
  const { error } = await supabase.rpc('request_report', {
    p_project_id: projectId,
    p_kind: asked.kind,
    p_from: asked.from,
  });
  return error ? refused(error, 'Asking for a report') : { ok: true };
}

/** "Approve and send" (F6-06): the report goes to each recipient when it is due. */
export async function approveReport(
  supabase: AppSupabase,
  reportId: unknown,
  now: Date,
): Promise<Told | Failure> {
  if (!isUuid(reportId)) return fail(WORKSPACE_MESSAGES.reportNotReady);
  const { error } = await supabase.rpc('approve_report', { p_report_id: reportId });
  if (error) return refused(error, 'Approving a report');
  const [emails, report] = await Promise.all([
    supabase.from('report_deliveries').select('due_at').eq('report_id', reportId).eq('state', 'due'),
    supabase.from('client_reports').select('sender:branding->>sender').eq('id', reportId).maybeSingle(),
  ]);
  const due = emails.data ?? [];
  // Approved is approved, even when what follows cannot be read just now.
  if (emails.error || report.error) return { ok: true, notice: 'Approved.' };
  if (due.length === 0)
    return {
      ok: true,
      notice: 'Approved. Nobody on the list gets reports, so nothing was emailed. Its link works now.',
    };
  const whom = `${plural(due.length, 'recipient')}${report.data?.sender ? ` as ${report.data.sender}` : ''}`;
  const later = due.some((each) => Date.parse(each.due_at) > now.getTime() + 60_000);
  return {
    ok: true,
    notice: later
      ? `Approved. It goes to ${whom}, at 9:00 on their own clock.`
      : `Approved. It is on its way to ${whom}.`,
  };
}

/** Decides against a draft: nobody gets it, and it leaves the lists. */
export async function discardReport(supabase: AppSupabase, reportId: unknown): Promise<Done | Failure> {
  if (!isUuid(reportId)) return fail(WORKSPACE_MESSAGES.reportNotReady);
  const { error } = await supabase.rpc('discard_report', { p_report_id: reportId });
  return error ? refused(error, 'Discarding a report') : { ok: true };
}

/** Sends a report again, to everybody on the list as it is now (F6-11). */
export async function resendReport(supabase: AppSupabase, reportId: unknown): Promise<Told | Failure> {
  if (!isUuid(reportId)) return fail(WORKSPACE_MESSAGES.reportNotReady);
  const { data: count, error } = await supabase.rpc('resend_report', { p_report_id: reportId });
  if (error) return refused(error, 'Sending a report again');
  return {
    ok: true,
    notice: `On its way again to ${plural(count, 'recipient')}. Opens and link views keep counting.`,
  };
}

/** Prints a report's PDF again after it failed. */
export async function printReportAgain(supabase: AppSupabase, reportId: unknown): Promise<Done | Failure> {
  if (!isUuid(reportId)) return fail(WORKSPACE_MESSAGES.reportNotReady);
  const { error } = await supabase.rpc('request_report_pdf', { p_report_id: reportId });
  return error ? refused(error, 'Asking for a report’s PDF') : { ok: true };
}

/** Puts the agency's words beside the report or one of its numbers; none take them away (F6-14). */
export async function commentReport(
  supabase: AppSupabase,
  reportId: unknown,
  place: unknown,
  typed: unknown,
): Promise<Told | Failure> {
  if (!isUuid(reportId)) return fail(WORKSPACE_MESSAGES.reportNotReady);
  const known = REPORT_COMMENT_PLACES.find((each) => each === place);
  if (!known) return fail(WORKSPACE_MESSAGES.reportPlace);
  const comment = words(typed);
  if (comment !== null && comment.length > REPORT_COMMENT_MAX) return fail(WORKSPACE_MESSAGES.reportComment);
  const { error } = await supabase.rpc('comment_report', {
    p_report_id: reportId,
    p_place: known,
    p_comment: comment,
  });
  if (error) return refused(error, 'Commenting on a report');
  return {
    ok: true,
    notice: comment === null ? 'Comment taken away.' : 'Comment saved. It shows wherever the report does.',
  };
}
