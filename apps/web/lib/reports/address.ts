import { REPORT_KIND_LABELS } from '@cq/core';
import { param, type Params } from '../tracking/filters';
import { isUuid } from '../workspaces/ids';

/*
 * The addresses of the Reports page (step 13; F6-06, F6-11). As on the other screens, what is shown is in
 * the address, and anything malformed shows the first view rather than an error.
 */

export const REPORT_TABS = ['schedule', 'sent', 'monthly', 'weekly'] as const;
export type ReportTab = (typeof REPORT_TABS)[number];

export const REPORT_TAB_LABELS: Readonly<Record<ReportTab, string>> = {
  schedule: 'Schedule and recipients',
  sent: 'Sent reports',
  ...REPORT_KIND_LABELS,
};

export interface ReportsQuery {
  readonly tab: ReportTab;
  /** The report a tab shows instead of the latest of its kind. */
  readonly report: string | null;
  /** The archive's page, from 1. */
  readonly page: number;
}

export function parseReportsQuery(params: Params): ReportsQuery {
  const asked = param(params, 'tab');
  const tab = REPORT_TABS.find((known) => known === asked) ?? 'schedule';
  const report = tab === 'monthly' || tab === 'weekly' ? param(params, 'report') : null;
  const page = tab === 'sent' ? Number(param(params, 'page')) : 1;
  return {
    tab,
    report: isUuid(report) ? report.toLowerCase() : null,
    page: Number.isInteger(page) && page > 0 && page < 1000 ? page : 1,
  };
}

export function reportsHref(projectBase: string, query: Partial<ReportsQuery> = {}): string {
  const search = new URLSearchParams();
  if (query.tab && query.tab !== 'schedule') search.set('tab', query.tab);
  if (query.report) search.set('report', query.report);
  if (query.page && query.page > 1) search.set('page', String(query.page));
  const text = search.toString();
  return `${projectBase}/reports${text === '' ? '' : `?${text}`}`;
}
