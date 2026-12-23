import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askForPageCheck,
  askForSiteCheck,
  createFixForPage,
  dueByDefault,
  markNamesUs,
  targetsOf,
} from '../../lib/sources/flows';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { table } from '../tracking/table';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { CORVANA, LISTICLE, NOW, P, REDDIT, W, prompt, promptId, sourcePage } from './rows';

/*
 * What a person does on the Sources screen, as requests to the database (step 12; F5-05, F5-07, F5-09).
 * The functions' own rules are tested against the real database in packages/db.
 */

let db: FakeDb;
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  db = fakeDb();
  db.on(
    'brands',
    'select',
    table([
      {
        id: CORVANA,
        workspace_id: W,
        project_id: P,
        name: 'Corvana CRM',
        role: 'client',
        parent_brand_id: null,
      },
    ]),
  );
  db.on(
    'brand_aliases',
    'select',
    table([
      { id: 'a1', workspace_id: W, project_id: P, brand_id: CORVANA, alias: 'Corvana', match_case: false },
    ]),
  );
  db.on('source_pages', 'select', table([LISTICLE, REDDIT, sourcePage(9, { project_id: W })]));
  db.on('prompts', 'select', table(Array.from({ length: 6 }, (_, index) => prompt(index + 1))));
  db.onRpc('create_fix', { data: 'f1', error: null });
});

describe('“Create fix” on a gap (F5-09)', () => {
  it('fills the fix in from the page: type, title, page, questions and a due date', async () => {
    expect(await createFixForPage(db.client, W, { projectId: P, pageId: LISTICLE.id }, NOW)).toEqual({
      ok: true,
      id: 'f1',
    });
    expect(db.rpcCalls).toEqual([
      {
        name: 'create_fix',
        args: {
          p_project_id: P,
          p_type: 'get_listed',
          p_title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
          p_targets: LISTICLE.prompt_ids.map((id) => ({ prompt_id: id, engines: null })),
          p_page_id: LISTICLE.id,
          p_due_on: '2026-12-19',
        },
      },
    ]);
  });

  it('makes a thread’s fix a reply in the client’s own name, never a listing (F5-14)', async () => {
    await createFixForPage(db.client, W, { projectId: P, pageId: REDDIT.id }, NOW);
    expect(db.rpcCalls[0]?.args).toMatchObject({
      p_type: 'community',
      p_title:
        'Reply in “Which CRM do you use for a small sales team? : r/smallbusiness”, disclosed as Corvana',
    });
  });

  it('refuses a page that is not the project’s, and says why the database did', async () => {
    const other = await createFixForPage(db.client, W, { projectId: P, pageId: sourcePage(9).id }, NOW);
    expect(other).toEqual({ ok: false, error: WORKSPACE_MESSAGES.pageGone });
    expect(await createFixForPage(db.client, W, { projectId: P, pageId: 'x' }, NOW)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.pageGone,
    });
    expect(db.rpcCalls).toEqual([]);
    db.onRpc('create_fix', { data: null, error: { code: '22023', hint: 'fix_exists', message: 'x' } });
    expect(await createFixForPage(db.client, W, { projectId: P, pageId: LISTICLE.id }, NOW)).toEqual({
      ok: false,
      error: 'The fix list already has a fix for that page.',
    });
  });

  it('targets each question as it is asked now, and none that is paused or names the client', () => {
    const versions = [
      prompt(1, { superseded_at: '2026-12-04T00:00:00Z' }),
      prompt(2, { status: 'paused' }),
      prompt(3, { is_branded: true }),
      prompt(4),
      prompt(5, { supersedes_id: promptId(1), version: 2 }),
    ];
    // The page was counted before the first question was edited.
    expect(targetsOf([promptId(1), promptId(2), promptId(3)], versions)).toEqual([
      { prompt_id: promptId(5), engines: null },
    ]);
    expect(targetsOf([], versions)).toEqual([]);
  });

  it('is due in two weeks, over a year’s end too', () => {
    expect(dueByDefault(new Date('2026-12-20T23:30:00Z'))).toBe('2027-01-03');
  });
});

describe('a person’s word on a page, and what the worker is asked (F5-05, F5-07)', () => {
  it('marks a page, takes it back, and asks for a page or the site to be read again', async () => {
    expect(await markNamesUs(db.client, LISTICLE.id, true)).toEqual({ ok: true });
    expect(await markNamesUs(db.client, LISTICLE.id, false)).toEqual({ ok: true });
    expect(await askForPageCheck(db.client, LISTICLE.id)).toEqual({ ok: true });
    expect(await askForSiteCheck(db.client, P)).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      { name: 'mark_page_names_us', args: { p_page_id: LISTICLE.id, p_names: true } },
      { name: 'mark_page_names_us', args: { p_page_id: LISTICLE.id, p_names: false } },
      { name: 'request_page_check', args: { p_page_id: LISTICLE.id } },
      { name: 'request_site_check', args: { p_project_id: P } },
    ]);
  });

  it('says the hour’s limit was reached, and asks nothing for an id that is none', async () => {
    db.onRpc('request_page_check', {
      data: null,
      error: { code: '54000', hint: 'source_rate', message: 'x' },
    });
    expect(await askForPageCheck(db.client, LISTICLE.id)).toEqual({
      ok: false,
      error: 'You’ve asked for as many checks or briefs as we allow in an hour. Try again in a while.',
    });
    db.rpcCalls.length = 0;
    for (const result of [
      await askForPageCheck(db.client, null),
      await markNamesUs(db.client, 'x', true),
      await askForSiteCheck(db.client, 'x'),
    ])
      expect(result.ok).toBe(false);
    expect(db.rpcCalls).toEqual([]);
  });
});
