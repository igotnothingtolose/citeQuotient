import { param, parseSite, type Params } from '../tracking/filters';

/*
 * The addresses of the Sources screen and the fix list (step 12). As on the tracking screens, what is
 * shown is in the address, and anything malformed shows the first view rather than an error.
 */

export const SOURCE_TABS = ['gaps', 'sites', 'own', 'check'] as const;
export type SourceTab = (typeof SOURCE_TABS)[number];

export const SOURCE_TAB_LABELS: Readonly<Record<SourceTab, string>> = {
  gaps: 'Pages that list rivals, not you',
  sites: 'Cited sites by who they help',
  own: 'Your cited pages',
  check: 'Site check',
};

export interface SourcesQuery {
  readonly tab: SourceTab;
  /** The gaps beyond the 20 strongest (F5-06), instead of those. */
  readonly archive: boolean;
  /** The site whose cited pages are open (F5-01). */
  readonly site: string | null;
}

export function parseSourcesQuery(params: Params): SourcesQuery {
  const asked = param(params, 'tab');
  const tab = SOURCE_TABS.find((known) => known === asked) ?? 'gaps';
  return {
    tab,
    archive: tab === 'gaps' && param(params, 'archive') === '1',
    site: tab === 'sites' ? parseSite(params) : null,
  };
}

export function sourcesHref(projectBase: string, query: Partial<SourcesQuery> = {}): string {
  const search = new URLSearchParams();
  if (query.tab && query.tab !== 'gaps') search.set('tab', query.tab);
  if (query.archive) search.set('archive', '1');
  if (query.site) search.set('site', query.site);
  const text = search.toString();
  return `${projectBase}/sources${text === '' ? '' : `?${text}`}`;
}

/** The fix list with one fix open. */
export const fixHref = (projectBase: string, fixId: string): string => `${projectBase}/fixes?fix=${fixId}`;
