import { INBOX_PATH, alertSettingsPath } from '@cq/alerts';
import { param, type Params } from '../tracking/filters';
import { isUuid } from '../workspaces/ids';
import { slackOutcome, type SlackOutcome } from './slack-words';

/*
 * The addresses of the Alerts page (step 14; F7-07, F7-11). The messages link to its rules
 * (`alertSettingsPath`), so both write a project's address the same way. Anything malformed shows the
 * first view rather than an error.
 */

export const ALERT_TABS = ['inbox', 'rules', 'preview'] as const;
export type AlertTab = (typeof ALERT_TABS)[number];

export const ALERT_TAB_LABELS: Readonly<Record<AlertTab, string>> = {
  inbox: 'Inbox',
  rules: 'Rules and channels',
  preview: 'Message preview',
};

export interface AlertsQuery {
  readonly tab: AlertTab;
  /** The project whose rules are shown; null for the first one. */
  readonly project: string | null;
  /** What came of connecting Slack or giving it up, when that is where the person comes from. */
  readonly slack: SlackOutcome | null;
  /** The inbox's page, from 1. */
  readonly page: number;
}

export function parseAlertsQuery(params: Params): AlertsQuery {
  const asked = param(params, 'tab');
  const tab = ALERT_TABS.find((known) => known === asked) ?? 'inbox';
  const project = tab === 'rules' ? param(params, 'project') : null;
  const page = tab === 'inbox' ? Number(param(params, 'page')) : 1;
  return {
    tab,
    project: isUuid(project) ? project.toLowerCase() : null,
    slack: tab === 'rules' ? slackOutcome(param(params, 'slack')) : null,
    page: Number.isInteger(page) && page > 0 && page < 1000 ? page : 1,
  };
}

/** `workspaceBase`: "/w/<id>". */
export function alertsHref(workspaceBase: string, query: Partial<AlertsQuery> = {}): string {
  if (query.tab === 'rules') {
    const path = alertSettingsPath(workspaceBase, query.project ?? null);
    return query.slack ? `${path}&slack=${query.slack}` : path;
  }
  const search = new URLSearchParams();
  if (query.tab && query.tab !== 'inbox') search.set('tab', query.tab);
  if (query.page && query.page > 1) search.set('page', String(query.page));
  const text = search.toString();
  return `${workspaceBase}${INBOX_PATH}${text === '' ? '' : `?${text}`}`;
}
