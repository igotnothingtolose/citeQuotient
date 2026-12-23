import { describe, expect, it } from 'vitest';
import {
  addGlobalName,
  fetchGlobalNames,
  GLOBAL_NAME_MESSAGES,
  removeGlobalName,
} from '../../lib/admin/ignored';
import { ADMIN_MESSAGES } from '../../lib/admin/ops';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue } from '../workspaces/fake-db';

/*
 * The founders' global ignore list on /admin (step 11 section 4.4; F4-08): what is read, and what is
 * said when a change is refused. Who may read and change it is the database's to decide, and its tests
 * are in packages/db and the RLS suite.
 */

const ID = '7a2b3c4d-0000-4000-8000-0000000000c1';
const TABLE = 'global_ignored_names';

describe('reading the list', () => {
  it('groups the names by what they are, in the order the database gives', async () => {
    const db = fakeDb();
    db.on(TABLE, 'select', {
      data: [
        { id: '1', name: 'Amazon', kind: 'marketplace' },
        { id: '2', name: 'Capterra', kind: 'publisher' },
        { id: '3', name: 'G2', kind: 'publisher' },
      ],
      error: null,
    });
    const groups = await fetchGlobalNames(db.client);
    expect(groups.map((group) => [group.kind, group.names.map((item) => item.name)])).toEqual([
      ['publisher', ['Capterra', 'G2']],
      ['marketplace', ['Amazon']],
      ['generic', []],
    ]);
    expect(db.queriesOn(TABLE)[0]!.filters).toContainEqual(['order', 'name', undefined]);
  });

  it('reads on past the first thousand, which is all the Data API answers with at once', async () => {
    const db = fakeDb();
    const page = (from: number, count: number) => ({
      data: Array.from({ length: count }, (_, i) => ({
        id: String(from + i),
        name: `Name ${from + i}`,
        kind: 'generic',
      })),
      error: null,
    });
    db.on(TABLE, 'select', page(0, 1000), page(1000, 2));
    const groups = await fetchGlobalNames(db.client);
    expect(groups.find((group) => group.kind === 'generic')!.names).toHaveLength(1002);
    expect(db.queriesOn(TABLE).map((query) => filterValue(query, 'range', 'range'))).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it('fails aloud rather than showing a list that is not all there', async () => {
    const db = fakeDb();
    db.on(TABLE, 'select', { data: null, error: { code: '08006', message: 'connection failure' } });
    await expect(fetchGlobalNames(db.client)).rejects.toThrow(
      'The global ignore list could not be read (08006)',
    );
  });
});

describe('adding a name', () => {
  it('keeps it as typed, with its spaces tidied', async () => {
    const db = fakeDb();
    expect(await addGlobalName(db.client, { name: '  SaaS  Review Hub ', kind: 'publisher' })).toEqual({
      ok: true,
      name: 'SaaS Review Hub',
    });
    expect(db.queriesOn(TABLE).map((query) => [query.op, query.payload])).toEqual([
      ['insert', { name: 'SaaS Review Hub', kind: 'publisher' }],
    ]);
  });

  it.each([
    [{ name: '   ', kind: 'publisher' }, WORKSPACE_MESSAGES.aliasText],
    [{ name: 'x'.repeat(121), kind: 'publisher' }, WORKSPACE_MESSAGES.aliasText],
    [{ name: 'two\u0007lines', kind: 'publisher' }, WORKSPACE_MESSAGES.aliasText],
    [{ name: null, kind: 'publisher' }, WORKSPACE_MESSAGES.aliasText],
    [{ name: 'SaaSReviewHub', kind: 'brand' }, GLOBAL_NAME_MESSAGES.kind],
    [{ name: 'SaaSReviewHub', kind: null }, GLOBAL_NAME_MESSAGES.kind],
  ])('refuses %j before asking the database', async (input, error) => {
    const db = fakeDb();
    expect(await addGlobalName(db.client, input)).toEqual({ ok: false, error });
    expect(db.queries).toEqual([]);
  });

  it.each([
    ['23505', GLOBAL_NAME_MESSAGES.listed],
    ['42501', ADMIN_MESSAGES.notFounder],
    ['57014', ADMIN_MESSAGES.failed],
  ])('says what the database’s refusal %s means', async (code, error) => {
    const db = fakeDb();
    db.on(TABLE, 'insert', { data: null, error: { code, message: 'refused' } });
    expect(await addGlobalName(db.client, { name: 'G2', kind: 'publisher' })).toEqual({ ok: false, error });
  });
});

describe('taking a name off', () => {
  it('names the one it took off', async () => {
    const db = fakeDb();
    db.on(TABLE, 'delete', { data: [{ name: 'Clutch' }], error: null });
    expect(await removeGlobalName(db.client, ID.toUpperCase())).toEqual({ ok: true, name: 'Clutch' });
    expect(filterValue(db.queriesOn(TABLE, 'delete')[0]!, 'eq', 'id')).toBe(ID);
  });

  it('says so when it had gone already, and never deletes without an id', async () => {
    const db = fakeDb();
    expect(await removeGlobalName(db.client, ID)).toEqual({ ok: false, error: GLOBAL_NAME_MESSAGES.gone });
    expect(await removeGlobalName(db.client, 'all')).toEqual({ ok: false, error: ADMIN_MESSAGES.invalid });
    expect(await removeGlobalName(db.client, null)).toEqual({ ok: false, error: ADMIN_MESSAGES.invalid });
    expect(db.queriesOn(TABLE, 'delete')).toHaveLength(1);
  });
});
