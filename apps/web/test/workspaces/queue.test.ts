import { beforeEach, describe, expect, it } from 'vitest';
import type { TrackedBrand } from '../../lib/workspaces/aliases';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import {
  fetchIgnoredNames,
  ignoreName,
  ignoredNotice,
  mergeName,
  mergedNotice,
  productNotice,
  restoreName,
  restoredNotice,
} from '../../lib/workspaces/queue';
import { fakeDb, type FakeDb } from './fake-db';

/*
 * The new-brand queue's decisions (step 11 section 4.4; F4-07, F4-08): what merging, ignoring and
 * putting back a name check, write and say. Row-level security, the recompute each one files and the
 * global list are tested against the real database in competitor-gaps.int.test.ts and
 * workspaces.int.test.ts.
 */

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const CORVANA = 'b0000000-0000-4000-8000-000000000001';
const PIPELOOP = 'b0000000-0000-4000-8000-000000000003';
const IGNORED = 'e0000000-0000-4000-8000-000000000001';

const brands: TrackedBrand[] = [
  { id: CORVANA, name: 'Corvana', role: 'client', parent_brand_id: null, source: 'user', aliases: [] },
  { id: PIPELOOP, name: 'PipeLoop', role: 'rival', parent_brand_id: null, source: 'user', aliases: [] },
];

let db: FakeDb;
beforeEach(() => {
  db = fakeDb();
  db.on('brands', 'select', { data: brands.map(({ aliases: _aliases, ...row }) => row), error: null });
  db.on('brand_aliases', 'insert', (query) => ({
    data: [{ id: 'a1', ...(query.payload as object) }],
    error: null,
  }));
});

describe('merging a name into a brand', () => {
  it('writes it as an alias without rules of its own', async () => {
    const result = await mergeName(db.client, W, {
      projectId: P,
      brandId: PIPELOOP,
      name: '  PipeLoop   CRM ',
    });
    expect(db.queriesOn('brand_aliases', 'insert').map((query) => query.payload)).toEqual([
      {
        workspace_id: W,
        brand_id: PIPELOOP,
        alias: 'PipeLoop CRM',
        script: 'latin',
        match_case: false,
        context_words: [],
      },
    ]);
    // A rival's name marks no prompt.
    expect(db.queriesOn('prompts')).toEqual([]);
    expect(result.ok && mergedNotice(result)).toBe(
      '“PipeLoop CRM” merged into PipeLoop. Past answers are being updated; the numbers follow.',
    );
  });

  it('marks the prompts that name the client by it, and says how many moved (F2-03)', async () => {
    db.on('prompts', 'select', {
      data: [
        { id: 'p1', text: 'korvana pricing', is_branded: false },
        { id: 'p2', text: 'Is Korvana good for clinics?', is_branded: false },
        { id: 'p3', text: 'best CRM for clinics', is_branded: false },
      ],
      error: null,
    });
    const result = await mergeName(db.client, W, { projectId: P, brandId: CORVANA, name: 'Korvana' });
    expect(result).toMatchObject({ ok: true, branded: 2 });
    expect(result.ok && mergedNotice(result)).toBe(
      '“Korvana” merged into Corvana. 2 prompts now name the client and leave the headline numbers, from the next check. The headline series restart there, marked on the chart. Past answers are being updated; the numbers follow.',
    );
  });

  it('asks for a brand, and refuses a name another one goes by', async () => {
    expect(await mergeName(db.client, W, { projectId: P, brandId: '', name: 'PipeLoop CRM' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.mergeBrand,
    });
    expect(await mergeName(db.client, W, { projectId: P, brandId: CORVANA, name: 'pipeloop' })).toEqual({
      ok: false,
      error: 'This project already tracks PipeLoop.',
    });
    expect(db.queriesOn('brand_aliases', 'insert')).toEqual([]);
  });

  it('says whose product a name kept apart is', () => {
    expect(
      productNotice({
        name: 'Corvana Desk',
        parent: { name: 'Corvana', role: 'client' },
        branded: 1,
        unbranded: 0,
      }),
    ).toBe(
      'Corvana Desk is kept apart as a product of Corvana. 1 prompt now names the client and leaves the headline numbers, from the next check. The headline series restart there, marked on the chart. Past answers are being updated; the numbers follow.',
    );
  });
});

describe('ignoring a name', () => {
  it('writes it with the reason, for this project alone', async () => {
    const result = await ignoreName(db.client, W, {
      projectId: P,
      name: ' SaaSReviewHub ',
      reason: 'not_a_brand',
    });
    expect(result).toEqual({ ok: true, name: 'SaaSReviewHub', reason: 'not_a_brand', client: 'Corvana' });
    expect(db.queriesOn('ignored_names', 'insert').map((query) => query.payload)).toEqual([
      { workspace_id: W, project_id: P, name: 'SaaSReviewHub', reason: 'not_a_brand' },
    ]);
  });

  it('says what each of its two meanings does to the numbers (S11-09)', () => {
    expect(ignoredNotice({ name: 'SaaSReviewHub', reason: 'not_a_brand', client: 'Corvana' })).toBe(
      'SaaSReviewHub ignored for Corvana. It won’t be queued again, and no answer counts it as a brand. Past answers are being updated; the numbers follow.',
    );
    expect(ignoredNotice({ name: 'Zentrail', reason: 'not_tracked', client: 'Corvana' })).toBe(
      'Zentrail ignored for Corvana. It won’t be queued again; share of voice still counts it.',
    );
  });

  it('refuses a tracked brand’s name, an unknown reason, and a project that is not there', async () => {
    const ignore = (input: { projectId?: unknown; name?: unknown; reason?: unknown }) =>
      ignoreName(db.client, W, { projectId: P, name: 'Ledgerly', reason: 'not_tracked', ...input });
    expect(await ignore({ name: 'PIPELOOP' })).toEqual({
      ok: false,
      error: '“PIPELOOP” counts as PipeLoop, so it cannot be ignored.',
    });
    expect(await ignore({ reason: 'spam' })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.ignoreReason });
    expect(await ignore({ name: ' ' })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasText });
    expect(await ignore({ projectId: 'x' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });
    db.on('brands', 'select', { data: [], error: null });
    expect(await ignore({})).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    expect(db.queriesOn('ignored_names')).toEqual([]);
  });

  it('says when it is on the list already', async () => {
    db.on('ignored_names', 'insert', { data: null, error: { code: '23505', message: 'duplicate' } });
    expect(await ignoreName(db.client, W, { projectId: P, name: 'Ledgerly', reason: 'not_tracked' })).toEqual(
      {
        ok: false,
        error: WORKSPACE_MESSAGES.ignoredAlready,
      },
    );
  });
});

describe('the ignore list', () => {
  it('is read for one project', async () => {
    const rows = [{ id: IGNORED, name: 'SaaSReviewHub', reason: 'not_a_brand' }];
    db.on('ignored_names', 'select', { data: rows, error: null });
    expect(await fetchIgnoredNames(db.client, P)).toEqual(rows);
    expect(db.queriesOn('ignored_names')[0]?.filters).toContainEqual(['eq', 'project_id', P]);
  });

  it('gives a name back, within this project and workspace', async () => {
    db.on('ignored_names', 'delete', { data: [{ name: 'SaaSReviewHub' }], error: null });
    expect(await restoreName(db.client, W, { projectId: P, ignoredId: IGNORED })).toEqual({
      ok: true,
      name: 'SaaSReviewHub',
    });
    expect(db.queriesOn('ignored_names', 'delete')[0]?.filters).toEqual([
      ['eq', 'id', IGNORED],
      ['eq', 'project_id', P],
      ['eq', 'workspace_id', W],
    ]);
    expect(restoredNotice('SaaSReviewHub')).toBe(
      'SaaSReviewHub is off the ignore list, and queued again once enough answers name it. Past answers are being updated; the numbers follow.',
    );
  });

  it('says when the name is not on it any more', async () => {
    const gone = { ok: false, error: WORKSPACE_MESSAGES.ignoredNotFound };
    db.on('ignored_names', 'delete', { data: [], error: null });
    expect(await restoreName(db.client, W, { projectId: P, ignoredId: IGNORED })).toEqual(gone);
    expect(await restoreName(db.client, W, { projectId: P, ignoredId: 'nope' })).toEqual(gone);
  });
});
