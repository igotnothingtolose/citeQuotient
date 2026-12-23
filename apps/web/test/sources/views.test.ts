import { describe, expect, it } from 'vitest';
import {
  fixHref,
  fixesHref,
  parseFixesQuery,
  parseSourcesQuery,
  sourcesHref,
} from '../../lib/sources/address';
import { askedOf, fixPill, modelsWords } from '../../lib/sources/gaps';
import { fetchOpenFixes, pageWords, siteWords } from '../../lib/sources/reads';
import { nextSiteCheck } from '../../lib/sources/site-check';
import { daysWords } from '../../lib/sources/sites';
import { formatDay, formatDays } from '../../lib/format';
import { table } from '../tracking/table';
import { fakeDb } from '../workspaces/fake-db';
import { FIXES, NOW, P, W, fix, fixId, request } from './rows';

describe('the address of the Sources screen', () => {
  it('names the tab, and what is open in it', () => {
    expect(parseSourcesQuery({})).toEqual({ tab: 'gaps', archive: false, site: null });
    expect(parseSourcesQuery({ tab: 'everything', site: 'x.in' })).toEqual({
      tab: 'gaps',
      archive: false,
      site: null,
    });
    expect(parseSourcesQuery({ tab: 'sites', site: 'crmratings.in', archive: '1' })).toEqual({
      tab: 'sites',
      archive: false,
      site: 'crmratings.in',
    });
    expect(parseSourcesQuery({ archive: '1' }).archive).toBe(true);
    expect(sourcesHref('/w/a/projects/b')).toBe('/w/a/projects/b/sources');
    expect(sourcesHref('/w/a/projects/b', { tab: 'gaps' })).toBe('/w/a/projects/b/sources');
    const site = sourcesHref('/w/a/projects/b', { tab: 'sites', site: 'profile:R&D पुणे' });
    expect(parseSourcesQuery(new URL(site, 'https://app.example').searchParams)).toEqual({
      tab: 'sites',
      archive: false,
      site: 'profile:R&D पुणे',
    });
  });
});

describe('the address of the fix list', () => {
  it('names the view, and the fix that is open', () => {
    expect(parseFixesQuery({})).toEqual({ view: 'table', fix: null });
    expect(parseFixesQuery({ view: 'board', fix: fixId(1).toUpperCase() })).toEqual({
      view: 'board',
      fix: fixId(1),
    });
    expect(parseFixesQuery({ view: 'calendar', fix: 'f1' })).toEqual({ view: 'table', fix: null });
    expect(fixesHref('/w/a/projects/b')).toBe('/w/a/projects/b/fixes');
    expect(fixHref('/w/a/projects/b', fixId(1))).toBe(`/w/a/projects/b/fixes?fix=${fixId(1)}`);
    const board = fixesHref('/w/a/projects/b', { view: 'board', fix: fixId(1) });
    expect(parseFixesQuery(new URL(board, 'https://app.example').searchParams)).toEqual({
      view: 'board',
      fix: fixId(1),
    });
  });
});

describe('the open fixes the menu counts (F5-09)', () => {
  it('counts what is to do or in progress, for each project', async () => {
    const other = '7a2b3c4d-0000-4000-8000-000000000009';
    const db = fakeDb();
    db.on('fixes', 'select', table([...FIXES, fix(9, { project_id: other, status: 'todo' })]));
    expect(await fetchOpenFixes(db.client, W)).toEqual(
      new Map([
        [P, 2],
        [other, 1],
      ]),
    );
  });
});

describe('the words around the counts', () => {
  it('writes days as a range, the end left out of the data and in the words', () => {
    expect(formatDays('2026-11-06', '2026-12-06')).toBe('6 Nov to 5 Dec 2026');
    expect(formatDays('2026-12-20', '2027-01-19')).toBe('20 Dec 2026 to 18 Jan 2027');
    expect(formatDay('2026-12-20', NOW)).toBe('20 Dec');
    expect(formatDay('2027-01-10', NOW)).toBe('10 Jan 2027');
  });

  it('counts “the last 30 days” while the counts go on, and names the days once they stand still', () => {
    // A weekly check that closed two days late: counted until its next.
    expect(daysWords({ window_to: '2026-12-06' }, new Date('2026-12-14T10:00:00Z'))).toBe('last 30 days');
    expect(daysWords({ window_to: '2026-12-06' }, new Date('2026-12-16T00:00:00Z'))).toBe(
      '30 days to 5 Dec 2026',
    );
    expect(daysWords(null, NOW)).toBe('last 30 days');
  });

  it('names a page by its title without the site’s name, or by its address', () => {
    const page = { site: 'crmguide.in', url: 'https://www.crmguide.in/top-10/' };
    expect(pageWords({ ...page, title: 'Top 10 CRM tools | CRM Guide' })).toBe('“Top 10 CRM tools”');
    expect(pageWords({ ...page, title: null })).toBe('crmguide.in/top-10');
    expect(siteWords('profile:sharma traders')).toBe('the business profile “sharma traders”');
  });

  it('names every model label behind the counts, or says none was given (SP-36)', () => {
    expect(
      modelsWords({
        model_labels: [
          { engine: 'chatgpt', label: 'gpt-6' },
          { engine: 'chatgpt', label: 'gpt-6-mini' },
          { engine: 'gemini', label: null },
        ],
      }),
    ).toBe('ChatGPT (gpt-6 and gpt-6-mini) and Gemini (no model label disclosed)');
    expect(modelsWords({ model_labels: [] })).toBe('');
  });

  it('checks the site next on the 1st of the next month, over a year’s end too', () => {
    expect(nextSiteCheck(NOW).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(nextSiteCheck(new Date('2026-11-30T23:59:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
});

describe('what became of a request', () => {
  const failed = request({
    state: 'failed',
    finished_at: '2026-12-05T09:00:00Z',
    failure: 'The page could not be checked. It is tried again tomorrow.',
  });

  it('waits while one is pending or running, whoever asked', () => {
    expect(askedOf([], null, NOW)).toEqual({ waiting: false, failure: null });
    expect(askedOf([request({ requested_by: null })], null, NOW).waiting).toBe(true);
    expect(askedOf([request({ state: 'running' }), failed], null, NOW)).toEqual({
      waiting: true,
      failure: null,
    });
  });

  it('says why the last one failed, for two days or until a check has worked', () => {
    expect(askedOf([failed], '2026-12-01T05:00:00Z', NOW).failure).toBe(failed.failure);
    expect(askedOf([failed], '2026-12-05T09:30:00Z', NOW).failure).toBeNull();
    expect(askedOf([failed], null, new Date('2026-12-07T09:00:01Z')).failure).toBeNull();
    // Asked again since, and done.
    const done = request({ state: 'done', finished_at: '2026-12-05T09:40:00Z' });
    expect(askedOf([done, failed], null, NOW).failure).toBeNull();
  });
});

describe('the fix beside a page or a finding', () => {
  it('is the one under way, else the newest one won', () => {
    expect(fixPill([])).toBeNull();
    const won = fix(1, { status: 'won' });
    const open = fix(2, { status: 'done' });
    expect(fixPill([won, open])).toEqual({ id: open.id, label: 'Fix: Done', open: true });
    expect(fixPill([won, fix(3, { status: 'won' })])).toEqual({ id: won.id, label: 'Fix: Won', open: false });
  });
});
