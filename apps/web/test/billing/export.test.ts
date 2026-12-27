import { dataExportObjectKey } from '@cq/adapters/storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchDataCopy, ownerDataExport } from '../../lib/billing/export';
import type { DataExportRow } from '../../lib/supabase/database';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { W } from './rows';

/*
 * The copy of a workspace's data where its Owner gets it (step 15 section 4.7; F8-13, SP-33). What is in it is
 * told in apps/worker, and who may ask for one in packages/db.
 */

const ID = '5e6f7a8b-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-27T15:00:00Z');

const copyRow = (over: Partial<DataExportRow> = {}): DataExportRow => ({
  workspace_id: W,
  id: ID,
  requested_at: '2026-12-27T14:18:00Z',
  state: 'ready',
  finished_at: '2026-12-27T14:20:36Z',
  bytes: 1_437_000,
  ...over,
});

let db: FakeDb;
const stored = (row: DataExportRow | null) => db.on('data_exports', 'select', { data: row, error: null });
beforeEach(() => {
  db = fakeDb();
});

describe('how far the copy is', () => {
  it('is nothing before one is asked for, then being made, then there for a week', async () => {
    stored(null);
    expect(await fetchDataCopy(db.client, W, NOW)).toEqual({ state: 'none' });
    stored(copyRow({ state: 'requested', finished_at: null, bytes: null }));
    expect(await fetchDataCopy(db.client, W, NOW)).toEqual({ state: 'making' });
    stored(copyRow());
    expect(await fetchDataCopy(db.client, W, NOW)).toEqual({
      state: 'ready',
      href: `/api/workspaces/${W}/export`,
      size: '1.4 MB',
      madeAt: '2026-12-27T14:20:36Z',
      keptUntil: '2027-01-03T14:20:36.000Z',
    });
    // Its file goes within seconds of that; nobody is led to it meanwhile.
    expect(await fetchDataCopy(db.client, W, new Date('2027-01-03T14:20:36Z'))).toEqual({ state: 'none' });
    stored(copyRow({ state: 'failed', bytes: null }));
    expect(await fetchDataCopy(db.client, W, NOW)).toEqual({ state: 'failed' });
    for (const query of db.queriesOn('data_exports', 'select'))
      expect(filterValue(query, 'eq', 'workspace_id')).toBe(W);
  });

  it('says when it cannot be read', async () => {
    db.on('data_exports', 'select', { data: null, error: { message: 'down' } });
    await expect(fetchDataCopy(db.client, W, NOW)).rejects.toThrow('Could not read the copy');
  });
});

describe('the download', () => {
  const openFile = vi.fn();
  const as = (role: 'owner' | 'admin' | 'member', status = 'active') => {
    db.on('members', 'select', { data: [{ workspace_id: W, role, status: 'active' }], error: null });
    db.on('workspaces', 'select', {
      data: [
        { id: W, type: 'agency', name: 'नॉर्थलाइट "Digital"', status, created_at: '2026-11-01T00:00:00Z' },
      ],
      error: null,
    });
  };
  const ask = (over: { user?: string | null; workspace?: string; store?: null; now?: Date } = {}) =>
    ownerDataExport(
      { supabase: db.client, userId: over.user === undefined ? 'u1' : over.user },
      over.workspace ?? W,
      over.store === null ? null : { openFile },
      over.now ?? NOW,
    );

  beforeEach(() => {
    vi.clearAllMocks();
    as('owner');
    stored(copyRow());
    openFile.mockImplementation(() =>
      Promise.resolve({ body: new Blob(['PK the copy']).stream(), contentType: 'application/zip' }),
    );
  });

  it('is the Owner’s, named by the workspace and the day, and never kept on the way', async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'application/zip',
      'content-length': '1437000',
      'content-disposition': `attachment; filename="Data export 2026-12-27.zip"; filename*=UTF-8''${encodeURIComponent('नॉर्थलाइट "Digital" - Data export 2026-12-27.zip')}`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    });
    expect(await response.text()).toBe('PK the copy');
    expect(openFile).toHaveBeenCalledWith(dataExportObjectKey(W, ID));
  });

  it('is there while the workspace waits for its deletion', async () => {
    as('owner', 'deletion_scheduled');
    expect((await ask()).status).toBe(200);
  });

  it('is nobody else’s (FD-15)', async () => {
    expect((await ask({ user: null })).status).toBe(401);
    expect((await ask({ workspace: '6f1c2a3b-0000-4000-8000-000000000002' })).status).toBe(404);
    for (const role of ['admin', 'member'] as const) {
      as(role);
      expect((await ask()).status).toBe(403);
    }
    expect(openFile).not.toHaveBeenCalled();
  });

  it('is not there before it is made, or after its week', async () => {
    for (const row of [
      null,
      copyRow({ state: 'requested', finished_at: null, bytes: null }),
      copyRow({ state: 'failed', bytes: null }),
    ]) {
      stored(row);
      expect((await ask()).status).toBe(404);
    }
    stored(copyRow());
    expect((await ask({ now: new Date('2027-01-03T14:20:36Z') })).status).toBe(404);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('says that it cannot be opened just now', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    openFile.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('R2 is away'));
    for (const over of [{}, {}, { store: null } as const]) {
      const response = await ask(over);
      expect(response.status).toBe(503);
      expect(await response.text()).toBe(
        'The file can’t be opened right now. Please try again in a few minutes.',
      );
    }
    db.on('data_exports', 'select', { data: null, error: { message: 'down' } });
    expect((await ask()).status).toBe(500);
    log.mockRestore();
  });
});
