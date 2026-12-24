import { alertSettingsPath, alertWords, factsSheetPath, INBOX_PATH, type Finding } from '@cq/alerts';
import { SAMPLE_ALERTS } from '@cq/alerts/sample';
import { describe, expect, it } from 'vitest';
import { alertsHref, parseAlertsQuery } from '../../lib/alerts/address';
import {
  parseAnswersQuery,
  parseAskedName,
  parseCompetitorFilters,
  type Params,
} from '../../lib/tracking/filters';
import { CORVANA, W } from './rows';

/* The Alerts page's own addresses, and the ones its messages lead to (step 14 section 4.4). */

const BASE = `/w/${W}`;
/** The path, query and fragment of an address of ours, the query as a page gets it. */
function opened(href: string): { path: string; params: Params; hash: string } {
  const url = new URL(href, 'https://app.example');
  return { path: url.pathname, params: Object.fromEntries(url.searchParams), hash: url.hash };
}

describe('the Alerts page’s addresses (F7-07)', () => {
  it('opens the inbox’s first page unless the address says otherwise', () => {
    expect(parseAlertsQuery({})).toEqual({ tab: 'inbox', project: null, slack: null, page: 1 });
    expect(alertsHref(BASE)).toBe(`${BASE}/alerts`);
    expect(alertsHref(BASE, { page: 3 })).toBe(`${BASE}/alerts?page=3`);
    expect(alertsHref(BASE, { tab: 'preview' })).toBe(`${BASE}/alerts?tab=preview`);
  });

  it.each([
    [{ tab: 'inbox', project: null, slack: null, page: 4 }],
    [{ tab: 'rules', project: CORVANA, slack: null, page: 1 }],
    [{ tab: 'rules', project: null, slack: null, page: 1 }],
    [{ tab: 'rules', project: CORVANA, slack: 'connected', page: 1 }],
    [{ tab: 'rules', project: null, slack: 'declined', page: 1 }],
    [{ tab: 'preview', project: null, slack: null, page: 1 }],
  ] as const)('reads back what it wrote: %o', (query) => {
    expect(parseAlertsQuery(opened(alertsHref(BASE, query)).params)).toEqual(query);
  });

  it('shows the first view for anything malformed, never an error', () => {
    for (const params of [
      { tab: 'billing', page: '2' },
      { page: '-1' },
      { page: '1.5' },
      { page: 'x' },
      { tab: 'preview', page: '3' },
    ] as Params[])
      expect(parseAlertsQuery(params)).toMatchObject({ project: null });
    expect(parseAlertsQuery({ page: '-1' }).page).toBe(1);
    expect(parseAlertsQuery({ page: '99999' }).page).toBe(1);
    expect(parseAlertsQuery({ tab: 'preview', page: '3' }).page).toBe(1);
    expect(parseAlertsQuery({ tab: 'rules', project: "x' or 1=1" }).project).toBeNull();
    for (const slack of ['toString', 'Connected', ''])
      expect(parseAlertsQuery({ tab: 'rules', slack }).slack).toBeNull();
    // A project and what came of connecting Slack belong to the rules alone.
    expect(parseAlertsQuery({ project: CORVANA, slack: 'connected' })).toMatchObject({
      project: null,
      slack: null,
    });
  });
});

describe('where a message leads (F7-06): each of its links opens what it names', () => {
  const place = { workspace: W, project: { id: CORVANA, name: 'Corvana CRM' } };
  const check = '6f1c2a3b-0000-4000-8000-0000000000d1';
  const linksOf = (finding: Finding) =>
    Object.fromEntries(
      alertWords(finding, place, 'new').links.map(({ label, path }) => [label, opened(path)] as const),
    );

  it('a drop: the week’s answers and the rivals, on its engine', () => {
    const links = linksOf(SAMPLE_ALERTS.sov_drop);
    expect(links['See the answers']!.path).toBe(`${BASE}/projects/${CORVANA}/answers`);
    expect(parseAnswersQuery(links['See the answers']!.params)).toMatchObject({
      week: '2026-11-30',
      engine: 'ai_mode',
    });
    expect(links['Competitors']!.path).toBe(`${BASE}/projects/${CORVANA}/competitors`);
    expect(parseCompetitorFilters(links['Competitors']!.params)).toMatchObject({
      week: '2026-11-30',
      engine: 'ai_mode',
    });
  });

  it('a new rival: an answer that names it, and its line in the new-brand queue', () => {
    const { facts } = SAMPLE_ALERTS.new_rival;
    const links = linksOf({ ...SAMPLE_ALERTS.new_rival, facts: { ...facts, link_id: check } });
    expect(links['See an answer']!.path).toBe(`${BASE}/projects/${CORVANA}/answers/${check}`);
    const queue = links['Decide what it is']!;
    expect(queue.path).toBe(`${BASE}/projects/${CORVANA}/competitors`);
    expect(queue.hash).toBe('#new-brands');
    expect(parseAskedName(queue.params)).toBe('Ledgerly');
    expect(parseCompetitorFilters(queue.params).week).toBe('2026-11-30');
  });

  it('a wrong fact: the runs that say it, and the facts sheet', () => {
    const { facts } = SAMPLE_ALERTS.wrong_fact;
    const links = linksOf({ ...SAMPLE_ALERTS.wrong_fact, facts: { ...facts, check_id: check } });
    expect(parseAnswersQuery(links['See the answers']!.params)).toMatchObject({ engine: 'chatgpt', check });
    // The card on Project setup has this id (facts-card.tsx).
    expect(links['Update facts sheet']!.path).toBe(`${BASE}/projects/${CORVANA}/setup`);
    expect(links['Update facts sheet']!.hash).toBe('#facts');
    expect(factsSheetPath(`${BASE}/projects/${CORVANA}`)).toBe(`${BASE}/projects/${CORVANA}/setup#facts`);
  });

  it('“Manage alerts”: the rules of the project, or the inbox’s page', () => {
    const settings = opened(alertSettingsPath(BASE, CORVANA));
    expect(settings.path).toBe(`${BASE}${INBOX_PATH}`);
    expect(parseAlertsQuery(settings.params)).toEqual({
      tab: 'rules',
      project: CORVANA,
      slack: null,
      page: 1,
    });
    expect(alertsHref(BASE)).toBe(`${BASE}${INBOX_PATH}`);
  });
});
