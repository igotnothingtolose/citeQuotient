import { beforeEach, describe, expect, it } from 'vitest';
import type { TrackedBrand } from '../../lib/workspaces/aliases';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import {
  addRival,
  addRivalSite,
  brandRemovedNotice,
  fetchRivalWebsites,
  removeBrand,
  removeRivalSite,
  rivalAddedNotice,
  rivalItems,
  rivalsFull,
  siteRemovedNotice,
  takenSites,
} from '../../lib/workspaces/rivals';
import { fakeDb, type FakeDb } from './fake-db';

/*
 * A project's rivals after setup (step 11; F4-07, F4-09, F4-12): what the Rivals card lists, and what
 * adding and removing one checks and writes. The database's own rules (up to 5, a website only from an
 * accepted check) are tested against the real one in workspaces.int.test.ts and competitor-gaps.int.test.ts.
 */

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const CORVANA = 'b0000000-0000-4000-8000-000000000001';
const PIPELOOP = 'b0000000-0000-4000-8000-000000000003';
const DESK = 'b0000000-0000-4000-8000-000000000004';
const REQUEST = 'c0000000-0000-4000-8000-000000000001';
const SITE = 'd0000000-0000-4000-8000-000000000001';

const brand = (row: Partial<TrackedBrand> & Pick<TrackedBrand, 'id' | 'name' | 'role'>): TrackedBrand => ({
  parent_brand_id: null,
  source: 'user',
  aliases: [],
  ...row,
});
const corvana = brand({ id: CORVANA, name: 'Corvana', role: 'client' });
const pipeloop = brand({
  id: PIPELOOP,
  name: 'PipeLoop',
  role: 'rival',
  aliases: [
    {
      id: 'a0000000-0000-4000-8000-000000000001',
      alias: 'Pipe Loop',
      match_case: false,
      context_words: [],
      script: 'latin',
    },
  ],
});
const desk = brand({ id: DESK, name: 'PipeLoop Desk', role: 'rival', parent_brand_id: PIPELOOP });

let db: FakeDb;
const tracked = (brands: readonly TrackedBrand[]) => {
  db.on('brands', 'select', { data: brands.map(({ aliases: _aliases, ...row }) => row), error: null });
  db.on('brand_aliases', 'select', {
    data: brands.flatMap((row) => row.aliases.map((alias) => ({ ...alias, brand_id: row.id }))),
    error: null,
  });
};

beforeEach(() => {
  db = fakeDb();
  tracked([corvana, pipeloop, desk]);
});

describe('room for a rival', () => {
  it('is up to 5, leaving out products and rivals that came with a file (S11-11)', () => {
    const rival = (index: number, row: Partial<TrackedBrand> = {}) =>
      brand({ id: `b${index}`, name: `Rival ${index}`, role: 'rival', ...row });
    const four = [1, 2, 3, 4].map((index) => rival(index));
    expect(rivalsFull([corvana, ...four, desk, rival(5, { source: 'import' })])).toBe(false);
    expect(rivalsFull([corvana, ...four, rival(5)])).toBe(true);
  });

  it('knows the websites a rival cannot be given, and why', () => {
    expect(
      takenSites(
        [
          { domain: 'corvana.example', final_domain: 'corvana.com' },
          { domain: 'corvana.in', final_domain: null },
        ],
        ['pipeloop.com'],
      ),
    ).toEqual({
      'pipeloop.com': WORKSPACE_MESSAGES.rivalSiteTaken,
      'corvana.example': WORKSPACE_MESSAGES.rivalSiteOwn,
      'corvana.com': WORKSPACE_MESSAGES.rivalSiteOwn,
      'corvana.in': WORKSPACE_MESSAGES.rivalSiteOwn,
    });
  });
});

describe('the rivals as the card lists them', () => {
  it('gives each rival its names, websites and the products kept apart from it (section 4.5)', () => {
    const imported = brand({ id: SITE, name: 'Zoho', role: 'rival', source: 'import' });
    const site = { id: SITE, domain: 'pipeloop.com', product_path: '/crm' };
    expect(rivalItems([corvana, pipeloop, desk, imported], new Map([[PIPELOOP, [site]]]))).toMatchObject([
      {
        name: 'PipeLoop',
        names: [{ name: 'PipeLoop', own: true }, { name: 'Pipe Loop' }],
        sites: [site],
        products: [{ id: DESK, name: 'PipeLoop Desk', names: [{ name: 'PipeLoop Desk' }] }],
        imported: false,
      },
      { name: 'Zoho', sites: [], products: [], imported: true },
    ]);
  });

  it('reads the websites of the rivals asked about, and nothing without any', async () => {
    db.on('rival_domains', 'select', {
      data: [
        { id: SITE, brand_id: PIPELOOP, domain: 'pipeloop.com', product_path: null },
        { id: REQUEST, brand_id: PIPELOOP, domain: 'pipeloop.in', product_path: null },
      ],
      error: null,
    });
    const sites = await fetchRivalWebsites(db.client, [pipeloop]);
    expect(sites.get(PIPELOOP)?.map((site) => site.domain)).toEqual(['pipeloop.com', 'pipeloop.in']);
    expect(await fetchRivalWebsites(db.client, [])).toEqual(new Map());
    expect(db.queriesOn('rival_domains')).toHaveLength(1);
  });
});

describe('adding a rival (F4-07)', () => {
  const draft = {
    name: '  Ledgerly ',
    requestId: REQUEST,
    aliases: [{ alias: 'Ledger ly', matchCase: false, contextWords: ['crm'] }],
  };

  it('sends its name, its accepted check and the names confirmed', async () => {
    db.onRpc('add_rival', { data: SITE, error: null });
    expect(await addRival(db.client, W, P, draft)).toEqual({ ok: true, name: 'Ledgerly' });
    expect(db.rpcCalls).toEqual([
      {
        name: 'add_rival',
        args: {
          p_project_id: P,
          p_name: 'Ledgerly',
          p_request_id: REQUEST,
          p_aliases: [{ alias: 'Ledger ly', match_case: false, context_words: ['crm'] }],
        },
      },
    ]);
  });

  it('takes a name from the answers without a website', async () => {
    db.onRpc('add_rival', { data: SITE, error: null });
    await addRival(db.client, W, P, { name: 'Ledgerly', requestId: null, aliases: [] });
    expect(db.rpcCalls[0]?.args).toMatchObject({ p_request_id: null, p_aliases: [] });
  });

  it('refuses a name, or an alias, that another brand goes by (S05-03)', async () => {
    expect(await addRival(db.client, W, P, { ...draft, name: 'pipe loop' })).toEqual({
      ok: false,
      error: '“pipe loop” already counts as PipeLoop. A name two brands share counts for neither.',
    });
    expect(
      await addRival(db.client, W, P, {
        ...draft,
        aliases: [{ alias: 'CORVANA', matchCase: false, contextWords: [] }],
      }),
    ).toEqual({ ok: false, error: 'This project already tracks Corvana.' });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('points to Edit when the website is for a rival tracked already', async () => {
    expect(await addRival(db.client, W, P, { ...draft, name: 'PipeLoop' })).toEqual({
      ok: false,
      error: 'This project already tracks PipeLoop. To give it this website, choose Edit beside its name.',
    });
    // Not from the new-brand queue, which has no website to give.
    expect(await addRival(db.client, W, P, { ...draft, name: 'PipeLoop', requestId: null })).toEqual({
      ok: false,
      error: 'This project already tracks PipeLoop.',
    });
  });

  it('refuses what is not a rival, and a project that is not this workspace’s', async () => {
    const add = (value: unknown, project: unknown = P) => addRival(db.client, W, project, value);
    expect(await add({ ...draft, name: ' ' })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.rivalName });
    expect(await add(null)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.rivalName });
    expect(await add({ ...draft, aliases: [{ alias: '' }] })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupInvalid,
    });
    expect(await add({ ...draft, requestId: 'x' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupInvalid,
    });
    expect(await add(draft, 'x')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    tracked([]);
    expect(await add(draft)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('says why the database refused: five rivals already, or a website that is taken', async () => {
    const refuse = async (hint: string) => {
      db.onRpc('add_rival', { data: null, error: { hint, message: 'refused' } });
      return addRival(db.client, W, P, draft);
    };
    expect(await refuse('rival_limit')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.rivalLimit });
    expect(await refuse('rival_site_own')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.rivalSiteOwn });
    expect(await refuse('setup_unchecked')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.setupUnchecked });
  });
});

describe('a rival’s website, and removing one', () => {
  it('saves a website from its check alone', async () => {
    expect(await addRivalSite(db.client, { brandId: PIPELOOP, requestId: REQUEST })).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      { name: 'add_rival_site', args: { p_brand_id: PIPELOOP, p_request_id: REQUEST } },
    ]);
    expect(await addRivalSite(db.client, { brandId: PIPELOOP, requestId: 'pipeloop.com' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupUnchecked,
    });
    db.onRpc('add_rival_site', { data: null, error: { hint: 'rival_site_taken', message: 'refused' } });
    expect(await addRivalSite(db.client, { brandId: PIPELOOP, requestId: REQUEST })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.rivalSiteTaken,
    });
  });

  it('removes a website of this workspace', async () => {
    db.on('rival_domains', 'delete', { data: [{ domain: 'pipeloop.com' }], error: null });
    expect(await removeRivalSite(db.client, W, { siteId: SITE })).toEqual({
      ok: true,
      domain: 'pipeloop.com',
    });
    expect(db.queriesOn('rival_domains')[0]?.filters).toEqual([
      ['eq', 'id', SITE],
      ['eq', 'workspace_id', W],
    ]);
    db.on('rival_domains', 'delete', { data: [], error: null });
    expect(await removeRivalSite(db.client, W, { siteId: SITE })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.rivalNotFound,
    });
  });

  it('removes a rival or a product, and never the client itself', async () => {
    db.on('brands', 'delete', {
      data: [{ name: 'PipeLoop', role: 'rival', parent_brand_id: null }],
      error: null,
    });
    expect(await removeBrand(db.client, W, { projectId: P, brandId: PIPELOOP })).toEqual({
      ok: true,
      name: 'PipeLoop',
      product: false,
      branded: 0,
      unbranded: 0,
    });
    // A rival's names never marked a prompt.
    expect(db.queriesOn('prompts')).toEqual([]);
    expect(db.queriesOn('brands', 'delete')[0]?.filters).toEqual([
      ['eq', 'id', PIPELOOP],
      ['eq', 'project_id', P],
      ['eq', 'workspace_id', W],
      ['or', 'or', 'role.eq.rival,parent_brand_id.not.is.null'],
    ]);
    // The client matches no row of that filter.
    db.on('brands', 'delete', { data: [], error: null });
    expect(await removeBrand(db.client, W, { projectId: P, brandId: CORVANA })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.rivalNotFound,
    });
  });

  it('marks the prompts again without the names of a product of the client', async () => {
    tracked([corvana, pipeloop]);
    db.on('brands', 'delete', {
      data: [{ name: 'Deskly', role: 'client', parent_brand_id: CORVANA }],
      error: null,
    });
    db.on('prompts', 'select', {
      data: [
        { id: 'p1', text: 'Is Deskly any good?', is_branded: true },
        { id: 'p2', text: 'Corvana reviews', is_branded: true },
      ],
      error: null,
    });
    const removed = await removeBrand(db.client, W, { projectId: P, brandId: DESK });
    expect(removed).toMatchObject({ product: true, branded: 0, unbranded: 1 });
    expect(removed.ok && brandRemovedNotice(removed)).toBe(
      'Deskly is no longer kept apart. 1 prompt no longer names the client and joins the headline numbers, from the next check. The headline series restart there, marked on the chart. Past answers are being updated; the numbers follow.',
    );
  });

  it('says what changed, and that the numbers follow', () => {
    expect(rivalAddedNotice('Ledgerly')).toBe(
      'Ledgerly is now a rival. Past answers are being updated; the numbers follow.',
    );
    const unmoved = { branded: 0, unbranded: 0 };
    expect(brandRemovedNotice({ name: 'PipeLoop', product: false, ...unmoved })).toBe(
      'PipeLoop is no longer a rival. Past answers are being updated; the numbers follow.',
    );
    expect(brandRemovedNotice({ name: 'PipeLoop Desk', product: true, ...unmoved })).toBe(
      'PipeLoop Desk is no longer kept apart. Past answers are being updated; the numbers follow.',
    );
    expect(siteRemovedNotice('pipeloop.com')).toContain(
      'pipeloop.com no longer counts as the rival’s own site.',
    );
  });
});
