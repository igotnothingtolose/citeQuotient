import { monthlyBooksObjectKey } from '@cq/adapters/storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { booksDownload, fetchBooks } from '../../lib/admin/books';
import type { AdminBooksRow } from '../../lib/supabase/database';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { booksRow } from './rows';

/*
 * The monthly books where the founders get them for our accountant (step 15 section 4.3; F8-15). What is in
 * them is told in apps/worker, and which months are ready in packages/db.
 */

let db: FakeDb;
const stored = (...rows: AdminBooksRow[]) => db.onRpc('admin_books', { data: rows, error: null });
beforeEach(() => {
  db = fakeDb();
  db.on('platform_admins', 'select', { data: [{ user_id: 'u1' }], error: null });
});

describe('the list of months', () => {
  const at = async (now: string, over: Partial<AdminBooksRow> = {}) => {
    stored(booksRow({ made_at: null, bytes: null, ...over }));
    const [month] = await fetchBooks(db.client, new Date(now));
    return month?.waits;
  };

  it('leads to each file that is made', async () => {
    stored(booksRow());
    expect(await fetchBooks(db.client, new Date('2027-01-05T09:00:00Z'))).toEqual([
      {
        key: '2026-12',
        month: 'December 2026',
        invoices: 11,
        creditNotes: 1,
        file: { href: '/api/admin/books/2026-12', size: '482 KB', madeAt: '2026-12-31T22:00:04Z' },
        waits: null,
      },
    ]);
  });

  it('says when the file of a month that still runs will be there, by India’s calendar', async () => {
    const running = { words: 'Made in the night of 1 Jan 2027', wrong: false };
    expect(await at('2026-12-08T06:00:00Z', { unprinted: 1 })).toEqual(running);
    expect(await at('2026-12-31T18:29:59Z')).toEqual(running);
    expect(await at('2026-12-31T18:30:00Z')).toEqual({
      words: 'Made at 03:30 in India, once it is compared with Razorpay',
      wrong: false,
    });
  });

  it('says what a month that is over waits for, and marks it after two nights', async () => {
    expect(await at('2027-01-01T06:00:00Z', { unprinted: 2 })).toEqual({
      words: 'Waits for 2 PDFs',
      wrong: false,
    });
    expect(await at('2027-01-03T06:00:00Z', { unprinted: 1 })).toEqual({
      words: 'Waits for 1 PDF',
      wrong: true,
    });
    expect(await at('2027-01-02T06:00:00Z')).toMatchObject({ wrong: false });
    expect(await at('2027-01-03T06:00:00Z')).toEqual({
      words: 'Not made yet: see the alerts, and when it was last compared with Razorpay',
      wrong: true,
    });
  });

  it('is not taken for empty when it cannot be read', async () => {
    db.onRpc('admin_books', { data: null, error: { code: '57014', message: 'canceled' } });
    await expect(fetchBooks(db.client, new Date())).rejects.toThrow('could not be read (57014)');
  });
});

describe('the download', () => {
  const openFile = vi.fn();
  const ask = (month = '2026-12', userId: string | null = 'u1') =>
    booksDownload({ supabase: db.client, userId }, month, { openFile });

  beforeEach(() => {
    vi.clearAllMocks();
    stored(booksRow());
    openFile.mockImplementation(() =>
      Promise.resolve({ body: new Blob(['PK the books']).stream(), contentType: 'application/zip' }),
    );
  });

  it('is a founder’s, named by its month, and never kept on the way', async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'application/zip',
      'content-length': '482113',
      'content-disposition': `attachment; filename="CiteQuotient books 2026-12.zip"; filename*=UTF-8''CiteQuotient%20books%202026-12.zip`,
      'cache-control': 'private, no-store',
    });
    expect(await response.text()).toBe('PK the books');
    expect(openFile).toHaveBeenCalledWith(monthlyBooksObjectKey('2026-12'));
  });

  it('does not exist for anyone else (SP-31)', async () => {
    expect((await ask('2026-12', null)).status).toBe(401);
    db.on('platform_admins', 'select', { data: [], error: null });
    expect((await ask()).status).toBe(404);
    expect(db.rpcCalls).toEqual([]);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('is not there for a month without a file, or for what is no month', async () => {
    stored(booksRow({ made_at: null, bytes: null }));
    for (const month of ['2026-12', '2026-11', '../exports', '']) expect((await ask(month)).status).toBe(404);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('says that it cannot be read or opened just now', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    openFile.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('R2 is away'));
    for (let count = 0; count < 2; count += 1) {
      const response = await ask();
      expect(response.status).toBe(503);
      expect(await response.text()).toBe(
        'The file can’t be opened right now. Please try again in a few minutes.',
      );
    }
    db.onRpc('admin_books', { data: null, error: { code: '57014', message: 'canceled' } });
    expect((await ask()).status).toBe(500);
    log.mockRestore();
  });
});
