import type { SwitchedRule } from '@cq/core';
import { cache } from 'react';
import { all } from '../sources/reads';
import type {
  AlertCheckRow,
  AlertNoticeRow,
  AlertRow,
  AlertSettingsRow,
  SlackConnectionRow,
} from '../supabase/database';
import { createClient, type AppSupabase } from '../supabase/server';

/*
 * What the Alerts page reads (step 14; F7-07, F7-11), with the signed-in person's session (SP-05): what
 * the worker found and told, and how each project is watched. No number is worked out here again: an
 * alert keeps the numbers of its message (S14-01).
 */

// The inbox -------------------------------------------------------------------------------------------

const ALERT_COLUMNS =
  'id, project_id, rule, key, facts, opened_at, seen_on, told_on, closed_at, closing, closed_by' as const;

export type InboxAlert = Pick<
  AlertRow,
  | 'id'
  | 'project_id'
  | 'rule'
  | 'key'
  | 'facts'
  | 'opened_at'
  | 'seen_on'
  | 'told_on'
  | 'closed_at'
  | 'closing'
  | 'closed_by'
>;

/** Alerts on one page of the inbox. */
export const INBOX_PAGE = 30;

/** Alerts of these projects, and the engines' notes, which are the workspace's. */
const ofProjects = (projects: readonly string[]): string =>
  ['project_id.is.null', ...(projects.length > 0 ? [`project_id.in.(${projects.join(',')})`] : [])].join(',');

/** A page of the inbox: open alerts first, then the closed ones, the latest first. */
export async function fetchInbox(
  supabase: AppSupabase,
  workspaceId: string,
  projects: readonly string[],
  page: number,
): Promise<{ readonly alerts: readonly InboxAlert[]; readonly more: boolean }> {
  const start = (page - 1) * INBOX_PAGE;
  const { data, error } = await supabase
    .from('alerts')
    .select(ALERT_COLUMNS)
    .eq('workspace_id', workspaceId)
    .or(ofProjects(projects))
    .order('closed_at', { ascending: false, nullsFirst: true })
    .order('opened_at', { ascending: false })
    .order('id')
    // One more than a page holds says whether there is another.
    .range(start, start + INBOX_PAGE);
  if (error) throw new Error(`Could not read alerts: ${error.message}`);
  return { alerts: data.slice(0, INBOX_PAGE), more: data.length > INBOX_PAGE };
}

/** The newest open alerts of these projects, for the all-clients screen. */
export async function fetchOpenAlerts(
  supabase: AppSupabase,
  workspaceId: string,
  projects: readonly string[],
  limit: number,
): Promise<InboxAlert[]> {
  if (projects.length === 0) return [];
  const { data, error } = await supabase
    .from('alerts')
    .select(ALERT_COLUMNS)
    .eq('workspace_id', workspaceId)
    .in('project_id', projects)
    .is('closed_at', null)
    .order('opened_at', { ascending: false })
    .order('id')
    .limit(limit);
  if (error) throw new Error(`Could not read open alerts: ${error.message}`);
  return data;
}

/** The workspace's latest alert, open or closed, for the message preview. */
export async function fetchLatestAlert(
  supabase: AppSupabase,
  workspaceId: string,
  projects: readonly string[],
): Promise<InboxAlert | null> {
  const { data, error } = await supabase
    .from('alerts')
    .select(ALERT_COLUMNS)
    .eq('workspace_id', workspaceId)
    .or(ofProjects(projects))
    .order('opened_at', { ascending: false })
    .order('id')
    .limit(1);
  if (error) throw new Error(`Could not read the latest alert: ${error.message}`);
  return data[0] ?? null;
}

/** How many alerts of each project are open: the counts in the menu and on the bell. */
export async function fetchOpenCounts(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<Map<string, number>> {
  const rows = await all('open alerts', (from, to) =>
    supabase
      .from('alerts')
      .select('project_id')
      .eq('workspace_id', workspaceId)
      .is('closed_at', null)
      .order('id')
      .range(from, to),
  );
  const counts = new Map<string, number>();
  for (const { project_id } of rows)
    if (project_id !== null) counts.set(project_id, (counts.get(project_id) ?? 0) + 1);
  return counts;
}

/** The same once per request: the shell and a page both show it. */
export const openCounts = cache(async (workspaceId: string) =>
  fetchOpenCounts(await createClient(), workspaceId),
);

/** The open alerts of the projects a page lists; those of an archived one are not among them. */
export const openIn = (counts: ReadonlyMap<string, number>, projects: readonly { id: string }[]): number =>
  projects.reduce((total, { id }) => total + (counts.get(id) ?? 0), 0);

const NOTICE_COLUMNS =
  'alert_id, told_on, told, channel, user_id, slack_channel_name, slack_failure, due_at, state, failure' as const;

/** One alert to one person or channel, and what became of it. */
export type Notice = Pick<
  AlertNoticeRow,
  | 'alert_id'
  | 'told_on'
  | 'told'
  | 'channel'
  | 'user_id'
  | 'slack_channel_name'
  | 'slack_failure'
  | 'due_at'
  | 'state'
  | 'failure'
>;

/** Whom these alerts were told to, by alert. */
export async function fetchNotices(
  supabase: AppSupabase,
  alerts: readonly string[],
): Promise<Map<string, Notice[]>> {
  const rows =
    alerts.length === 0
      ? []
      : await all('alert messages', (from, to) =>
          supabase
            .from('alert_notices')
            .select(NOTICE_COLUMNS)
            .in('alert_id', alerts)
            .neq('state', 'cancelled')
            .order('id')
            .range(from, to),
        );
  const notices = new Map<string, Notice[]>();
  for (const row of rows) notices.set(row.alert_id, [...(notices.get(row.alert_id) ?? []), row]);
  return notices;
}

// How projects are watched ----------------------------------------------------------------------------

export type AlertSettings = Omit<AlertSettingsRow, 'workspace_id' | 'updated_at' | 'muted_by'>;

const SETTINGS_COLUMNS =
  'project_id, sov_drop, new_rival, wrong_fact, quiet_from, slack_channel_id, slack_channel_name, slack_failure, slack_failed_at, muted_until' as const;

/** Every project's settings, by project. */
export async function fetchAlertSettings(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<Map<string, AlertSettings>> {
  const { data, error } = await supabase
    .from('alert_settings')
    .select(SETTINGS_COLUMNS)
    .eq('workspace_id', workspaceId);
  if (error) throw new Error(`Could not read alert settings: ${error.message}`);
  return new Map(data.map((settings) => [settings.project_id, settings]));
}

export type SlackConnection = Omit<SlackConnectionRow, 'workspace_id' | 'team_id'>;

/** The Slack the workspace is connected to, or was until Slack took our access back; null for none. */
export async function fetchSlackConnection(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<SlackConnection | null> {
  const { data, error } = await supabase
    .from('slack_connections')
    .select('team_name, connected_by, connected_at, lost_at, lost_reason')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the Slack connection: ${error.message}`);
  return data;
}

/** The members on each project's list, by project. */
export async function fetchAlertRecipients(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<Map<string, string[]>> {
  const rows = await all('alert recipients', (from, to) =>
    supabase
      .from('alert_recipients')
      .select('project_id, user_id')
      .eq('workspace_id', workspaceId)
      .order('project_id')
      .order('user_id')
      .range(from, to),
  );
  const lists = new Map<string, string[]>();
  for (const { project_id, user_id } of rows)
    lists.set(project_id, [...(lists.get(project_id) ?? []), user_id]);
  return lists;
}

/** What the rules made of a check. */
export type JudgedCheck = Pick<AlertCheckRow, 'cadence' | 'checked_on' | 'outcome'>;

/** The last weekly and the last daily check the rules ran over; neither before the first. */
export async function fetchLastJudged(supabase: AppSupabase, projectId: string): Promise<JudgedCheck[]> {
  const last = await Promise.all(
    (['weekly', 'daily'] as const).map(async (cadence) => {
      const { data, error } = await supabase
        .from('alert_checks')
        .select('cadence, checked_on, outcome')
        .eq('project_id', projectId)
        .eq('cadence', cadence)
        .order('checked_on', { ascending: false })
        .limit(1);
      if (error) throw new Error(`Could not read the last checks: ${error.message}`);
      return data;
    }),
  );
  return last.flat();
}

/** The last alert a message went out about, with what it said then. */
export type SentAlert = Pick<AlertRow, 'rule' | 'key' | 'told_on' | 'told_facts' | 'closed_at'>;

export async function fetchLastSent(
  supabase: AppSupabase,
  projectId: string,
  rule: SwitchedRule,
): Promise<SentAlert | null> {
  const { data, error } = await supabase
    .from('alerts')
    .select('rule, key, told_on, told_facts, closed_at')
    .eq('project_id', projectId)
    .eq('rule', rule)
    .not('told_on', 'is', null)
    .order('told_on', { ascending: false })
    .order('opened_at', { ascending: false })
    .limit(1);
  if (error) throw new Error(`Could not read the last alert sent: ${error.message}`);
  return data[0] ?? null;
}

/** The clock the signed-in member has set for their quiet hours; null for the workspace's. */
export async function fetchMyTimeZone(
  supabase: AppSupabase,
  workspaceId: string,
  userId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from('members')
    .select('time_zone')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`Could not read your time zone: ${error.message}`);
  return data?.time_zone ?? null;
}

/** Whether alerts are on for everybody: the founders turn them on once they have read the replay (S14-20). */
export async function fetchAlertsOn(supabase: AppSupabase): Promise<boolean> {
  const { data, error } = await supabase.rpc('client_alerts_on');
  if (error) throw new Error(`Could not read whether alerts are on: ${error.message}`);
  return data;
}
