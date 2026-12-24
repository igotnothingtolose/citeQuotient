import { SEND_DAYS_OF, type ReportKind } from '@cq/core';
import type { ReportSummary } from '@cq/reports';
import { all } from '../sources/reads';
import type {
  ClientLinkRow,
  ClientReportRow,
  ReportDeliveryRow,
  ReportRecipientRow,
  ReportScheduleRow,
} from '../supabase/database';
import type { AppSupabase } from '../supabase/server';

/*
 * What the Reports page reads (step 13 sections 4.3 and 4.5; F6-06, F6-11), with the signed-in person's
 * session (SP-05): the schedules, the recipients, the reports and what became of their emails. A report's
 * numbers are read as they were frozen; nothing here computes one.
 */

/** Reports on a page of the archive. */
export const ARCHIVE_PAGE = 20;

export type Schedule = Pick<ReportScheduleRow, 'kind' | 'enabled' | 'send_on' | 'hold'>;

/** Both schedules. One that nobody has set is off, on the first of its days, and holds (S13-08). */
export async function fetchSchedules(
  supabase: AppSupabase,
  projectId: string,
): Promise<Readonly<Record<ReportKind, Schedule>>> {
  const { data, error } = await supabase
    .from('report_schedules')
    .select('kind, enabled, send_on, hold')
    .eq('project_id', projectId);
  if (error) throw new Error(`Could not read the report schedules: ${error.message}`);
  const of = (kind: ReportKind): Schedule =>
    data.find((row) => row.kind === kind) ?? {
      kind,
      enabled: false,
      send_on: SEND_DAYS_OF[kind][0]!,
      hold: true,
    };
  return { monthly: of('monthly'), weekly: of('weekly') };
}

export type Recipient = Pick<
  ReportRecipientRow,
  'id' | 'email' | 'name' | 'note' | 'time_zone' | 'paused' | 'paused_at' | 'paused_note'
>;

/** Everybody on the list, the paused ones too. */
export async function fetchRecipients(supabase: AppSupabase, projectId: string): Promise<Recipient[]> {
  const { data, error } = await supabase
    .from('report_recipients')
    .select('id, email, name, note, time_zone, paused, paused_at, paused_note')
    .eq('project_id', projectId)
    .is('removed_at', null)
    .order('created_at')
    .order('id');
  if (error) throw new Error(`Could not read the recipients: ${error.message}`);
  return data;
}

/** A report without its pages: what the archive and the banners say of it. */
export type ReportLine = Pick<
  ClientReportRow,
  | 'id'
  | 'kind'
  | 'period_from'
  | 'period_to'
  | 'requested_by'
  | 'created_at'
  | 'send_on'
  | 'hold'
  | 'state'
  | 'made_at'
  | 'failure'
  | 'released_at'
  | 'baseline'
  | 'pdf_state'
  | 'pdf_bytes'
> & {
  /** Null until it is made. */
  readonly title: string | null;
  readonly summary: ReportSummary | null;
};

const LINE =
  'id, kind, period_from, period_to, requested_by, created_at, send_on, hold, state, made_at, failure, released_at, baseline, pdf_state, pdf_bytes, title:report->>title, summary:report->summary' as const;

/** A page of every report of the project but the discarded drafts, the newest first (F6-11). */
export async function fetchArchive(
  supabase: AppSupabase,
  projectId: string,
  page: number,
): Promise<{ readonly lines: ReportLine[]; readonly more: boolean }> {
  const start = (page - 1) * ARCHIVE_PAGE;
  const { data, error } = await supabase
    .from('client_reports')
    .select(LINE)
    .eq('project_id', projectId)
    .neq('state', 'discarded')
    .order('created_at', { ascending: false })
    .order('id')
    // One more than a page holds says whether there is another.
    .range(start, start + ARCHIVE_PAGE);
  if (error) throw new Error(`Could not read the reports: ${error.message}`);
  return { lines: data.slice(0, ARCHIVE_PAGE), more: data.length > ARCHIVE_PAGE };
}

export type Delivery = Pick<
  ReportDeliveryRow,
  | 'id'
  | 'report_id'
  | 'email'
  | 'name'
  | 'round'
  | 'due_at'
  | 'state'
  | 'sent_at'
  | 'with_pdf'
  | 'failure'
  | 'delivered_at'
  | 'bounced_at'
  | 'complained_at'
  | 'opens'
  | 'last_opened_at'
>;

/** The emails of some reports, each report's first sending first. */
export const fetchDeliveries = (supabase: AppSupabase, reportIds: readonly string[]): Promise<Delivery[]> =>
  reportIds.length === 0
    ? Promise.resolve([])
    : all('report emails', (from, to) =>
        supabase
          .from('report_deliveries')
          .select(
            'id, report_id, email, name, round, due_at, state, sent_at, with_pdf, failure, delivered_at, bounced_at, complained_at, opens, last_opened_at',
          )
          .in('report_id', reportIds)
          .order('round')
          .order('email')
          .order('id')
          .range(from, to),
      );

export type ReportLink = Pick<ClientLinkRow, 'token' | 'agency_path' | 'views' | 'last_viewed_at'>;

/** The link of each of some reports, by the report's id. One that is not made yet has none. */
export async function fetchReportLinks(
  supabase: AppSupabase,
  reportIds: readonly string[],
): Promise<ReadonlyMap<string, ReportLink>> {
  if (reportIds.length === 0) return new Map();
  const { data, error } = await supabase
    .from('client_links')
    .select('report_id, token, agency_path, views, last_viewed_at')
    .eq('kind', 'report')
    .in('report_id', reportIds);
  if (error) throw new Error(`Could not read the report links: ${error.message}`);
  return new Map(data.flatMap(({ report_id, ...link }) => (report_id === null ? [] : [[report_id, link]])));
}

/** The project of each of some reports: the audit log keeps the report's id alone. */
export async function fetchProjectsOfReports(
  supabase: AppSupabase,
  reportIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (reportIds.length === 0) return new Map();
  const { data, error } = await supabase
    .from('client_reports')
    .select('id, project_id')
    .in('id', [...new Set(reportIds)]);
  if (error) throw new Error(`Could not read whose the reports are: ${error.message}`);
  return new Map(data.map((row) => [row.id, row.project_id]));
}

export type MadeReport = ReportLine & Pick<ClientReportRow, 'report' | 'branding' | 'comments'>;

/** One report with its pages: the one asked for, or the latest of its kind that has been made. */
export async function fetchMadeReport(
  supabase: AppSupabase,
  projectId: string,
  kind: ReportKind,
  reportId: string | null,
): Promise<MadeReport | null> {
  const made = supabase
    .from('client_reports')
    .select(`${LINE}, report, branding, comments`)
    .eq('project_id', projectId)
    .eq('kind', kind)
    .in('state', ['held', 'released']);
  const { data, error } = await (
    reportId === null
      ? made.order('created_at', { ascending: false }).order('id').limit(1)
      : made.eq('id', reportId)
  ).maybeSingle();
  if (error) throw new Error(`Could not read the report: ${error.message}`);
  return data;
}
