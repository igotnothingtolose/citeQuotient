import { SWITCHED_RULES } from '@cq/core';
import { text } from '../auth/input';
import type { AppSupabase } from '../supabase/server';
import { refused, type Done, type Failure } from '../workspaces/flows';
import { isUuid } from '../workspaces/ids';
import { WORKSPACE_MESSAGES } from '../workspaces/messages';

/*
 * What a person can change about a project's alerts (step 14; F7-05, F7-07): its rules, its quiet hours,
 * who is on its list, its Slack channel, whether it is muted, and the clock their own quiet hours go by.
 * The database checks each with the person's own session (SP-05): the Owner and the Admins for a project,
 * anybody for themself (S14-15). An alert itself is closed by doing what it asks for, never from here
 * (S14-16).
 */

/** What was done, in words for the page. */
type Told = Done<{ readonly notice: string }>;

const fail = (error: string): Failure => ({ ok: false, error });

/** Turns a rule on or off. Off closes the alerts it has open. */
export async function setRule(
  supabase: AppSupabase,
  projectId: unknown,
  { rule: asked, on }: { readonly rule: unknown; readonly on: boolean },
): Promise<Told | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const rule = SWITCHED_RULES.find((known) => known === asked);
  if (!rule) return fail(WORKSPACE_MESSAGES.alertRule);
  const { error } = await supabase.rpc('set_alert_rule', {
    p_project_id: projectId,
    p_rule: rule,
    p_on: on,
  });
  if (error) return refused(error, 'Changing an alert rule');
  return { ok: true, notice: on ? 'Rule on, from the next check.' : 'Rule off. Its open alerts are closed.' };
}

/** The hour quiet hours start, or none for an empty value. */
export async function setQuietHours(
  supabase: AppSupabase,
  projectId: unknown,
  from: unknown,
): Promise<Told | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const typed = text(from);
  const hour = typed === '' ? null : Number(typed);
  if (hour !== null && !Number.isInteger(hour)) return fail(WORKSPACE_MESSAGES.quietHours);
  const { error } = await supabase.rpc('set_alert_quiet_hours', { p_project_id: projectId, p_from: hour });
  if (error) return refused(error, 'Changing quiet hours');
  return { ok: true, notice: hour === null ? 'Quiet hours off.' : 'Quiet hours saved.' };
}

/** Puts a member on a project's list, or takes them off it. */
export async function setRecipient(
  supabase: AppSupabase,
  projectId: unknown,
  { userId, on }: { readonly userId: unknown; readonly on: boolean },
): Promise<Told | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  if (!isUuid(userId)) return fail(WORKSPACE_MESSAGES.alertRecipient);
  const { error } = await supabase.rpc('set_alert_recipient', {
    p_project_id: projectId,
    p_user_id: userId,
    p_on: on,
  });
  if (error) return refused(error, 'Changing who gets alerts');
  return { ok: true, notice: on ? 'Added to the list.' : 'Taken off the list.' };
}

/**
 * The Slack channel a project's alerts go to, as the list of channels has it, or none for an empty value.
 * One that took no message is tried again when it is chosen again.
 */
export async function setChannel(
  supabase: AppSupabase,
  projectId: unknown,
  { id, name }: { readonly id: unknown; readonly name: unknown },
): Promise<Told | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const channel = text(id) === '' ? null : { id: text(id), name: text(name) };
  const { error } = await supabase.rpc('set_alert_channel', {
    p_project_id: projectId,
    p_channel_id: channel?.id ?? null,
    p_channel_name: channel?.name ?? null,
  });
  if (error) return refused(error, 'Choosing a Slack channel');
  return {
    ok: true,
    notice: channel ? `Alerts go to #${channel.name} from now on.` : 'Slack off. Alerts go by email only.',
  };
}

/** Mutes a project for 7 days, or ends that. */
export async function setMuted(
  supabase: AppSupabase,
  projectId: unknown,
  on: boolean,
): Promise<Told | Failure> {
  if (!isUuid(projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const { error } = await supabase.rpc('mute_alerts', { p_project_id: projectId, p_on: on });
  if (error) return refused(error, 'Muting a project');
  return {
    ok: true,
    notice: on
      ? 'Project muted for 7 days. Its alerts wait in the inbox.'
      : 'No longer muted. What still stands is told at the next check.',
  };
}

/** The clock of the person who asks, in every project of the workspace. */
export async function setMyTimeZone(
  supabase: AppSupabase,
  workspaceId: string,
  timeZone: unknown,
): Promise<Told | Failure> {
  const { error } = await supabase.rpc('set_alert_time_zone', {
    p_workspace_id: workspaceId,
    p_time_zone: text(timeZone),
  });
  if (error) return refused(error, 'Setting a time zone');
  return { ok: true, notice: 'Time zone saved, for every project here.' };
}
