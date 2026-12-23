import { beforeEach, describe, expect, it } from 'vitest';
import {
  addProduct,
  aliasNotice,
  clientOf,
  fetchTrackedBrands,
  nameItems,
  ownerOf,
  parseAlias,
  removeName,
  rulesWords,
  saveName,
  sharedName,
  type BrandAlias,
  type NameChange,
  type TrackedBrand,
} from '../../lib/workspaces/aliases';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, type FakeDb } from './fake-db';

/*
 * The names a project's brands go by (step 08 section 4.2, F2-03; step 11 sections 4.3 and 4.6, F4-09
 * and F4-12): what the Aliases and Rivals cards take in, refuse, write and say.
 */

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const CORVANA = 'b0000000-0000-4000-8000-000000000001';
const DESK = 'b0000000-0000-4000-8000-000000000002';
const PIPELOOP = 'b0000000-0000-4000-8000-000000000003';
const A1 = 'a0000000-0000-4000-8000-000000000001';
const A2 = 'a0000000-0000-4000-8000-000000000002';

const alias = (id: string, name: string, rules: Partial<BrandAlias> = {}): BrandAlias => ({
  id,
  alias: name,
  match_case: false,
  context_words: [],
  script: 'latin',
  ...rules,
});
const brand = (
  id: string,
  name: string,
  role: TrackedBrand['role'],
  aliases: readonly BrandAlias[] = [],
  parent: string | null = null,
): TrackedBrand => ({ id, name, role, parent_brand_id: parent, source: 'user', aliases });

let db: FakeDb;

/** The project's brands and prompts as the database answers for them. */
function tracked(
  brands: readonly TrackedBrand[],
  prompts: readonly { text: string; branded?: boolean }[] = [],
) {
  db.on('brands', 'select', {
    data: brands.map(({ aliases: _aliases, ...row }) => row),
    error: null,
  });
  db.on('brand_aliases', 'select', {
    data: brands.flatMap((row) => row.aliases.map((item) => ({ ...item, brand_id: row.id }))),
    error: null,
  });
  db.on('prompts', 'select', {
    data: prompts.map((prompt, index) => ({
      id: `p${index + 1}`,
      text: prompt.text,
      is_branded: prompt.branded ?? false,
    })),
    error: null,
  });
}

beforeEach(() => {
  db = fakeDb();
  db.on('brand_aliases', 'insert', (query) => ({
    data: [{ id: A2, ...(query.payload as object) }],
    error: null,
  }));
  db.on('brand_aliases', 'update', (query) => ({
    data: [{ id: A1, ...(query.payload as object) }],
    error: null,
  }));
  db.on('brand_aliases', 'delete', { data: [{ id: A1 }], error: null });
});

describe('an alias as typed', () => {
  it('tidies spaces, keeps Devanagari, and refuses empty, long or multi-line names', () => {
    expect(parseAlias('  Halvex   One ')).toBe('Halvex One');
    expect(parseAlias('कोर्वाना')).toBe('कोर्वाना');
    expect(parseAlias('   ')).toBeNull();
    expect(parseAlias('x'.repeat(121))).toBeNull();
    expect(parseAlias('x'.repeat(120))).toHaveLength(120);
    expect(parseAlias('Halvex\u0007')).toBeNull();
    expect(parseAlias(null)).toBeNull();
  });
});

describe('a brand’s names as the cards list them', () => {
  it('puts the brand’s own name first, with the rules an alias spelled like it carries', () => {
    const plum = brand(PIPELOOP, 'Plum', 'rival', [
      alias(A1, 'Plum Goodness'),
      alias(A2, 'plum', { match_case: true, context_words: ['skincare', 'serum'] }),
    ]);
    expect(nameItems(plum)).toEqual([
      {
        id: A2,
        name: 'Plum',
        own: true,
        matchCase: true,
        contextWords: ['skincare', 'serum'],
        rules: 'with these exact capitals, near “skincare” or “serum”',
        devanagari: false,
      },
      {
        id: A1,
        name: 'Plum Goodness',
        own: false,
        matchCase: false,
        contextWords: [],
        rules: '',
        devanagari: false,
      },
    ]);
    expect(nameItems(brand(CORVANA, 'कोर्वाना', 'client'))).toMatchObject([
      { id: null, own: true, rules: '', devanagari: true },
    ]);
  });

  it('says a name’s rules in words', () => {
    expect(rulesWords({ matchCase: false, contextWords: ['crm'] })).toBe('near “crm”');
    expect(rulesWords({ matchCase: false, contextWords: ['crm', 'sales', 'leads'] })).toBe(
      'near “crm”, “sales” or “leads”',
    );
    expect(rulesWords({ matchCase: true, contextWords: [] })).toBe('with these exact capitals');
  });

  it('knows which brand goes by a name, whatever its case, accents or apostrophes', () => {
    const brands = [
      brand(CORVANA, 'Corvana', 'client', [alias(A1, 'Corvana CRM')]),
      brand(PIPELOOP, 'L’Oréal', 'rival'),
    ];
    expect(ownerOf(brands, 'CORVANA crm')?.name).toBe('Corvana');
    expect(ownerOf(brands, "L'Oreal")?.name).toBe('L’Oréal');
    expect(ownerOf(brands, 'Corvan')).toBeNull();
    expect(sharedName('corvana crm', brands[0]!)).toBe(
      '“corvana crm” already counts as Corvana. A name two brands share counts for neither.',
    );
    expect(sharedName('corvana', brands[0]!)).toBe('This project already tracks Corvana.');
  });

  it('reads the project’s brands with their names, and tells the client from its products', async () => {
    tracked([
      brand(CORVANA, 'Corvana', 'client', [alias(A1, 'Corvana CRM')]),
      brand(DESK, 'Corvana Desk', 'client', [], CORVANA),
      brand(PIPELOOP, 'PipeLoop', 'rival'),
    ]);
    const brands = await fetchTrackedBrands(db.client, W, P);
    expect(brands.map((row) => [row.name, row.aliases.map((item) => item.alias)])).toEqual([
      ['Corvana', ['Corvana CRM']],
      ['Corvana Desk', []],
      ['PipeLoop', []],
    ]);
    expect(clientOf(brands)?.name).toBe('Corvana');
    expect(clientOf([...brands].reverse())?.name).toBe('Corvana');
    // Scoped to the workspace as well as the project, and no aliases are asked for without brands.
    expect(db.queriesOn('brands')[0]?.filters).toEqual(
      expect.arrayContaining([
        ['eq', 'workspace_id', W],
        ['eq', 'project_id', P],
      ]),
    );
    tracked([]);
    expect(await fetchTrackedBrands(db.client, W, P)).toEqual([]);
    expect(db.queriesOn('brand_aliases')).toHaveLength(1);
  });
});

describe('adding a name', () => {
  const save = (brandId: string, name: string, rules: { matchCase?: unknown; contextWords?: unknown } = {}) =>
    saveName(db.client, W, { projectId: P, brandId, alias: name, matchCase: null, ...rules });

  it('gives a rival a name, with the rules of an everyday word (F4-12)', async () => {
    tracked([brand(CORVANA, 'Corvana', 'client'), brand(PIPELOOP, 'PipeLoop', 'rival')]);
    const result = await save(PIPELOOP, ' Loop ', { matchCase: 'on', contextWords: 'CRM, sales ,crm' });
    expect(result).toMatchObject({
      ok: true,
      change: 'added',
      alias: 'Loop',
      matchCase: true,
      contextWords: ['crm', 'sales'],
      brand: { name: 'PipeLoop', role: 'rival' },
      branded: 0,
      unbranded: 0,
    });
    expect(db.queriesOn('brand_aliases', 'insert')[0]?.payload).toEqual({
      workspace_id: W,
      brand_id: PIPELOOP,
      alias: 'Loop',
      script: 'latin',
      match_case: true,
      context_words: ['crm', 'sales'],
    });
    // A rival's name marks no prompt.
    expect(db.queriesOn('prompts')).toHaveLength(0);
  });

  it('marks the prompts that name the client again, its products’ names among them (F2-03)', async () => {
    tracked(
      [
        brand(CORVANA, 'Corvana', 'client'),
        brand(DESK, 'Helpwell', 'client', [], CORVANA),
        brand(PIPELOOP, 'PipeLoop', 'rival'),
      ],
      [
        { text: 'Is Halvex One worth it?' },
        { text: 'Best CRM for small teams' },
        { text: 'Helpwell pricing', branded: true },
        { text: 'PipeLoop pricing' },
      ],
    );
    const result = await save(CORVANA, 'Halvex One');
    expect(result).toMatchObject({ ok: true, change: 'added', branded: 1, unbranded: 0 });
    const updates = db.queriesOn('prompts', 'update');
    expect(updates.map((query) => [query.payload, query.filters[0]])).toEqual([
      [{ is_branded: true }, ['eq', 'id', 'p1']],
    ]);
  });

  it('refuses a name another brand goes by, because it would count for neither (S05-03)', async () => {
    tracked([
      brand(CORVANA, 'Corvana', 'client', [alias(A1, 'Corvana CRM')]),
      brand(PIPELOOP, 'PipeLoop', 'rival'),
    ]);
    expect(await save(PIPELOOP, 'corvana crm')).toEqual({
      ok: false,
      error: '“corvana crm” already counts as Corvana. A name two brands share counts for neither.',
    });
    expect(await save(CORVANA, 'Pipeloop')).toEqual({
      ok: false,
      error: 'This project already tracks PipeLoop.',
    });
    expect(db.queriesOn('brand_aliases', 'insert')).toHaveLength(0);
  });

  it('refuses a name the brand has already, and one it cannot read', async () => {
    tracked([brand(CORVANA, 'Corvana', 'client'), brand(PIPELOOP, 'PipeLoop', 'rival', [alias(A1, 'Loop')])]);
    expect(await save(PIPELOOP, 'Loop')).toEqual({
      ok: false,
      error: '“Loop” already counts as PipeLoop.',
    });
    expect(await save(CORVANA, 'CORVANA')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasTaken });
    expect(await save(CORVANA, '  ')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasText });
    expect(await save('nonsense', 'Loop')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    // A brand of another project, or of another workspace.
    expect(await save(DESK, 'Loop')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
  });

  it('changes the rules of a name it has, and writes the brand’s own name only while it has rules', async () => {
    tracked([brand(CORVANA, 'Corvana', 'client'), brand(PIPELOOP, 'Loop', 'rival', [alias(A1, 'PipeLoop')])]);
    expect(await save(PIPELOOP, 'PipeLoop', { contextWords: 'crm' })).toMatchObject({
      ok: true,
      change: 'changed',
      contextWords: ['crm'],
    });
    const [update] = db.queriesOn('brand_aliases', 'update');
    expect(update?.payload).toMatchObject({ alias: 'PipeLoop', match_case: false, context_words: ['crm'] });
    expect(update?.filters).toEqual([
      ['eq', 'id', A1],
      ['eq', 'brand_id', PIPELOOP],
    ]);

    // Its own name, an everyday word: written down with the word it needs nearby …
    expect(await save(PIPELOOP, 'Loop', { contextWords: 'crm' })).toMatchObject({ change: 'changed' });
    expect(db.queriesOn('brand_aliases', 'insert')[0]?.payload).toMatchObject({
      alias: 'Loop',
      context_words: ['crm'],
    });
    // … and taken off again once it counts anywhere.
    tracked([
      brand(CORVANA, 'Corvana', 'client'),
      brand(PIPELOOP, 'Loop', 'rival', [alias(A1, 'Loop', { context_words: ['crm'] })]),
    ]);
    expect(await save(PIPELOOP, 'Loop')).toMatchObject({ ok: true, change: 'changed', contextWords: [] });
    expect(db.queriesOn('brand_aliases', 'delete')[0]?.filters[0]).toEqual(['eq', 'id', A1]);
  });

  it('says so when the name changed meanwhile, rather than failing', async () => {
    tracked([brand(CORVANA, 'Corvana', 'client'), brand(PIPELOOP, 'PipeLoop', 'rival', [alias(A1, 'Loop')])]);
    db.on('brand_aliases', 'insert', { data: null, error: { code: '23505', message: 'duplicate key' } });
    expect(await save(PIPELOOP, 'Pipe Loop')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasChanged });
    db.on('brand_aliases', 'update', { data: [], error: null });
    expect(await save(PIPELOOP, 'Loop', { matchCase: true })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.aliasChanged,
    });
  });
});

describe('keeping a product apart from its brand (section 4.5)', () => {
  const NEW = 'b0000000-0000-4000-8000-000000000009';
  beforeEach(() => {
    db.on('brands', 'insert', (query) => ({
      data: [{ id: NEW, source: 'user', ...(query.payload as object) }],
      error: null,
    }));
  });

  it('writes it as a brand of its own that records whose product it is', async () => {
    tracked([brand(CORVANA, 'Corvana', 'client'), brand(PIPELOOP, 'PipeLoop', 'rival')]);
    const result = await addProduct(db.client, W, {
      projectId: P,
      brandId: PIPELOOP,
      name: ' PipeLoop  Desk ',
    });
    expect(result).toMatchObject({
      ok: true,
      name: 'PipeLoop Desk',
      parent: { name: 'PipeLoop' },
      branded: 0,
      unbranded: 0,
    });
    expect(db.queriesOn('brands', 'insert').map((query) => query.payload)).toEqual([
      {
        workspace_id: W,
        project_id: P,
        name: 'PipeLoop Desk',
        role: 'rival',
        parent_brand_id: PIPELOOP,
      },
    ]);
    // A rival's product marks no prompt.
    expect(db.queriesOn('prompts')).toEqual([]);
  });

  it('marks the prompts that name a product of the client: it is still the client’s (F2-03)', async () => {
    tracked(
      [brand(CORVANA, 'Corvana', 'client')],
      [{ text: 'Is Deskly any good?' }, { text: 'best CRM' }, { text: 'Corvana reviews', branded: true }],
    );
    const result = await addProduct(db.client, W, { projectId: P, brandId: CORVANA, name: 'Deskly' });
    expect(result).toMatchObject({ ok: true, branded: 1, unbranded: 0 });
    expect(db.queriesOn('brands', 'insert')[0]?.payload).toMatchObject({ role: 'client' });
    expect(db.queriesOn('prompts', 'update')).toMatchObject([
      {
        payload: { is_branded: true },
        filters: [
          ['eq', 'id', 'p1'],
          ['is', 'superseded_at', null],
        ],
      },
    ]);
  });

  it('refuses a product of a product, a tracked name, and a brand of another project', async () => {
    tracked([
      brand(CORVANA, 'Corvana', 'client', [alias(A1, 'Corvana CRM')]),
      brand(DESK, 'Corvana Desk', 'client', [], CORVANA),
    ]);
    const add = (input: { brandId?: unknown; name?: unknown }) =>
      addProduct(db.client, W, { projectId: P, brandId: CORVANA, name: 'Corvana Mail', ...input });
    expect(await add({ brandId: DESK })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.mergeProduct });
    expect(await add({ name: 'corvana crm' })).toEqual({
      ok: false,
      error: '“corvana crm” already counts as Corvana. A name two brands share counts for neither.',
    });
    expect(await add({ brandId: PIPELOOP })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.mergeBrand });
    expect(await add({ name: '' })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasText });
    expect(db.queriesOn('brands', 'insert')).toEqual([]);
    // Someone else added a brand by that name meanwhile.
    db.on('brands', 'insert', { data: null, error: { code: '23505', message: 'duplicate' } });
    expect(await add({})).toEqual({ ok: false, error: WORKSPACE_MESSAGES.brandNameTaken });
  });
});

describe('removing a name', () => {
  const remove = (aliasId: string) => removeName(db.client, W, { projectId: P, aliasId });

  it('takes it off its brand, and marks the prompts again for the client', async () => {
    tracked(
      [
        brand(CORVANA, 'Corvana', 'client', [alias(A1, 'Halvex')]),
        brand(PIPELOOP, 'PipeLoop', 'rival', [alias(A2, 'Loop')]),
      ],
      [{ text: 'Halvex pricing', branded: true }],
    );
    expect(await remove(A1)).toMatchObject({
      ok: true,
      change: 'removed',
      alias: 'Halvex',
      brand: { name: 'Corvana' },
      branded: 0,
      unbranded: 1,
    });
    db.on('brand_aliases', 'delete', { data: [{ id: A2 }], error: null });
    expect(await remove(A2)).toMatchObject({ ok: true, brand: { name: 'PipeLoop' }, unbranded: 0 });
  });

  it('says when the name, or the project, is not there any more', async () => {
    tracked([brand(CORVANA, 'Corvana', 'client', [alias(A1, 'Halvex')])]);
    expect(await remove(A2)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasNotFound });
    db.on('brand_aliases', 'delete', { data: [], error: null });
    expect(await remove(A1)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasNotFound });
    tracked([]);
    expect(await remove(A1)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    expect(await removeName(db.client, W, { projectId: P, aliasId: 'x' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.aliasNotFound,
    });
  });
});

describe('what the cards say', () => {
  const change = (overrides: Partial<NameChange>): NameChange => ({
    change: 'added',
    alias: 'Halvex One',
    matchCase: false,
    contextWords: [],
    brand: { name: 'Corvana', role: 'client', parent_brand_id: null },
    branded: 0,
    unbranded: 0,
    ...overrides,
  });

  it('names the prompts that moved, and where the series restart', () => {
    expect(aliasNotice(change({ branded: 1 }))).toBe(
      'Added “Halvex One”. 1 prompt now names the client and leaves the headline numbers, from the next check. The headline series restart there, marked on the chart.',
    );
    expect(aliasNotice(change({ change: 'removed', alias: 'Halvex', unbranded: 2 }))).toBe(
      'Removed “Halvex”. 2 prompts no longer name the client and join the headline numbers, from the next check. The headline series restart there, marked on the chart.',
    );
    expect(aliasNotice(change({ alias: 'Halvex' }))).toBe(
      'Added “Halvex”. No prompt changed. Past answers are matched again with the client’s names.',
    );
  });

  it('says whose name changed for a rival, and for a product of the client kept apart', () => {
    const rival = { name: 'PipeLoop', role: 'rival', parent_brand_id: null } as const;
    expect(aliasNotice(change({ alias: 'Pipe Loop', brand: rival }))).toBe(
      'Added “Pipe Loop” to PipeLoop’s names. Past answers are being updated; the numbers follow.',
    );
    expect(aliasNotice(change({ alias: 'Loop', brand: rival, contextWords: ['crm'] }))).toBe(
      'Added “Loop” to PipeLoop’s names, counted only near “crm”. Past answers are being updated; the numbers follow.',
    );
    expect(aliasNotice(change({ change: 'changed', alias: 'Loop', brand: rival }))).toBe(
      '“Loop” now counts wherever an answer names it. Past answers are being updated; the numbers follow.',
    );
    expect(
      aliasNotice(
        change({
          change: 'removed',
          alias: 'Desk',
          brand: { name: 'Corvana Desk', role: 'client', parent_brand_id: CORVANA },
        }),
      ),
    ).toBe(
      'Removed “Desk” from Corvana Desk’s names. No prompt changed. Past answers are matched again with the client’s names.',
    );
  });
});
