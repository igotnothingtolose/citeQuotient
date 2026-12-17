import { FolderRawStore, MemoryRawStore, R2RawStore } from '@cq/adapters/storage';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canReadScreenshots,
  priceWords,
  requestScreenshot,
  screenshotImagePath,
  screenshotImageResponse,
  screenshotStore,
  screenshotView,
} from '../../lib/evidence/screenshots';
import type { ScreenshotOffer } from '../../lib/supabase/database';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue } from '../workspaces/fake-db';

/*
 * Screenshots on request (step 09 section 4.3; F3-12): what the card offers, the request it files
 * and how our copy is served. What may be taken (Google's engines, DataForSEO's 7 days, the monthly
 * cap, one live request per answer) is decided by the database and tested in packages/db; the job
 * that takes them is tested in the worker.
 */

const WS = '6f1c2a3b-0000-4000-8000-000000000001';
const PROJECT = '7a2b3c4d-0000-4000-8000-000000000002';
const LINK = 'a1000000-0000-4000-8000-000000000001';
const SHOT = '5c000000-0000-4000-8000-000000000001';
const KEY = `screenshots/${WS}/${SHOT}.png`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

const offer = (extra: Partial<ScreenshotOffer> = {}): ScreenshotOffer => ({
  offer_ends: '2026-12-14T05:12:00Z',
  open: true,
  used: 3,
  cap: 50,
  price_micros: 4000,
  currency: 'USD',
  latest: null,
  ...extra,
});

const latest = (state: 'pending' | 'running' | 'done' | 'failed', extra = {}) => ({
  id: SHOT,
  state,
  requested_at: '2026-12-08T09:00:00Z',
  finished_at: state === 'done' || state === 'failed' ? '2026-12-08T09:00:40Z' : null,
  image_type: state === 'done' ? ('image/png' as const) : null,
  failure: state === 'failed' ? 'DataForSEO did not answer.' : null,
  ...extra,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('what the card offers (section 4.3)', () => {
  it('offers nothing for an answer with no results page to take', () => {
    expect(screenshotView(null, WS, PROJECT, true)).toBeNull();
    expect(screenshotView(offer({ offer_ends: null, open: false }), WS, PROJECT, true)).toBeNull();
  });

  it('shows the window, the month’s count and the price, and our copy once taken', () => {
    expect(screenshotView(offer(), WS, PROJECT, true)).toEqual({
      offerEnds: '2026-12-14T05:12:00Z',
      open: true,
      used: 3,
      cap: 50,
      price: '$0.004',
      latest: null,
    });
    expect(screenshotView(offer({ latest: latest('done') }), WS, PROJECT, true)?.latest).toEqual({
      state: 'done',
      requestedAt: '2026-12-08T09:00:00Z',
      finishedAt: '2026-12-08T09:00:40Z',
      failure: null,
      image: `/api/workspaces/${WS}/projects/${PROJECT}/screenshots/${SHOT}`,
    });
    // Taken, but this server cannot read the storage it is kept in: no broken image.
    expect(screenshotView(offer({ latest: latest('done') }), WS, PROJECT, false)?.latest?.image).toBeNull();
    expect(screenshotView(offer({ latest: latest('running') }), WS, PROJECT, true)?.latest?.image).toBeNull();
    expect(screenshotImagePath(WS, PROJECT, SHOT)).toBe(
      `/api/workspaces/${WS}/projects/${PROJECT}/screenshots/${SHOT}`,
    );
  });

  it('writes DataForSEO’s price as the card shows it', () => {
    expect(priceWords(4000, 'USD')).toBe('$0.004');
    expect(priceWords(4800, 'USD')).toBe('$0.0048');
    expect(priceWords(1_000_000, 'USD')).toBe('$1');
    expect(priceWords(4000, 'EUR')).toBe('0.004 EUR');
  });

  it('reads screenshots from R2 with the web app’s own key, or locally from the worker’s folder', () => {
    const r2 = {
      R2_ACCOUNT_ID: 'a'.repeat(32),
      R2_ACCESS_KEY_ID: 'read-only-key-id',
      R2_SECRET_ACCESS_KEY: 'not-a-real-secret',
      R2_BUCKET: 'cq-staging',
    };
    const production = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;
    const store = screenshotStore({ ...production, ...r2 });
    expect(store).toBeInstanceOf(R2RawStore);
    expect((store as R2RawStore).label).toBe('r2:cq-staging');
    expect(canReadScreenshots({ ...production, ...r2 })).toBe(true);
    expect(screenshotStore({ NODE_ENV: 'development' })).toBeInstanceOf(FolderRawStore);
    expect(canReadScreenshots({ NODE_ENV: 'development' })).toBe(true);
    // Deployed without the key: nothing is read, and the card says so instead of a broken image.
    expect(screenshotStore(production)).toBeNull();
    expect(screenshotStore({ ...production, ...r2, R2_BUCKET: '' })).toBeNull();
    expect(canReadScreenshots(production)).toBe(false);
  });
});

describe('the request (section 4.3)', () => {
  it('files it with the person’s own session, the database deciding the rest', async () => {
    const db = fakeDb();
    db.on('screenshots', 'insert', { data: null, error: null });
    expect(
      await requestScreenshot(db.client, WS, { projectId: PROJECT.toUpperCase(), linkId: LINK }),
    ).toEqual({
      ok: true,
    });
    expect(db.queries).toHaveLength(1);
    expect(db.queries[0]).toMatchObject({
      table: 'screenshots',
      op: 'insert',
      payload: { workspace_id: WS, project_id: PROJECT, link_id: LINK },
    });
  });

  it('asks nothing for ids that are not ids', async () => {
    const db = fakeDb();
    for (const input of [
      { projectId: 'corvana', linkId: LINK },
      { projectId: PROJECT, linkId: 'A01_chatgpt_r1' },
      { projectId: PROJECT, linkId: undefined },
    ])
      expect(await requestScreenshot(db.client, WS, input)).toEqual({
        ok: false,
        error: WORKSPACE_MESSAGES.projectNotFound,
      });
    expect(db.queries).toEqual([]);
  });

  it('says in words why the database refused it', async () => {
    const cases = [
      [{ code: '22023', hint: 'screenshot_not_offered', message: 'not offered' }, 'screenshotNotOffered'],
      [{ code: '22023', hint: 'screenshot_window', message: 'window' }, 'screenshotWindow'],
      [{ code: '22023', hint: 'screenshot_cap', message: 'cap' }, 'screenshotCap'],
      [{ code: '22023', hint: 'screenshot_requested', message: 'requested' }, 'screenshotRequested'],
      // Two requests at once: the second meets the first's row.
      [{ code: '23505', message: 'duplicate key value violates unique constraint' }, 'screenshotRequested'],
      [{ code: '22023', hint: 'workspace_unavailable', message: 'unavailable' }, 'deletionScheduled'],
    ] as const;
    for (const [error, message] of cases) {
      const db = fakeDb();
      db.on('screenshots', 'insert', { data: null, error });
      expect(await requestScreenshot(db.client, WS, { projectId: PROJECT, linkId: LINK })).toEqual({
        ok: false,
        error: WORKSPACE_MESSAGES[message],
      });
    }
  });
});

describe('our copy, for members only (section 4.3)', () => {
  const row = { id: SHOT, state: 'done', image_key: KEY, image_type: 'image/png' };

  async function serve(
    reply: { data: unknown; error: unknown },
    store: MemoryRawStore | null,
    userId = 'u1',
  ) {
    const db = fakeDb();
    db.on('screenshots', 'select', reply as never);
    const response = await screenshotImageResponse({ supabase: db.client, userId }, WS, PROJECT, SHOT, store);
    return { response, db };
  }

  it('serves the image as the worker recorded it, kept by the person’s browser only', async () => {
    const store = new MemoryRawStore();
    await store.putFile(KEY, PNG, 'image/png');
    const { response, db } = await serve({ data: row, error: null }, store);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'content-type': 'image/png',
      'content-length': String(PNG.byteLength),
      'content-disposition': `inline; filename="screenshot-${SHOT}.png"`,
      'cache-control': 'private, max-age=86400, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    });
    // Row-level security decides who reads the row; the row is matched to the address's workspace.
    const query = db.queries[0]!;
    expect(query.table).toBe('screenshots');
    expect(filterValue(query, 'eq', 'id')).toBe(SHOT);
    expect(filterValue(query, 'eq', 'workspace_id')).toBe(WS);
    expect(filterValue(query, 'eq', 'project_id')).toBe(PROJECT);
  });

  it('refuses everyone else, and says when it cannot be read', async () => {
    const store = new MemoryRawStore();
    await store.putFile(KEY, PNG, 'image/png');
    const status = async (reply: { data: unknown; error: unknown }, from: MemoryRawStore | null = store) =>
      (await serve(reply, from)).response.status;

    // Signed out: nothing is asked.
    const signedOut = await serve({ data: row, error: null }, store, '');
    expect(signedOut.response.status).toBe(401);
    expect(signedOut.db.queries).toEqual([]);
    // Another workspace's (row-level security returns nothing), not taken yet, or failed.
    expect(await status({ data: null, error: null })).toBe(404);
    expect(await status({ data: { ...row, state: 'running', image_key: null }, error: null })).toBe(404);
    expect(await status({ data: { ...row, image_type: 'text/html' }, error: null })).toBe(404);
    // Gone from storage, or no storage to read.
    expect(await status({ data: { ...row, image_key: `screenshots/${WS}/other.png` }, error: null })).toBe(
      404,
    );
    expect(await status({ data: row, error: null }, null)).toBe(503);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await status({ data: null, error: { code: '57014', message: 'timeout' } })).toBe(500);

    const db = fakeDb();
    const malformed = await screenshotImageResponse(
      { supabase: db.client, userId: 'u1' },
      WS,
      PROJECT,
      '../raw/secret',
      store,
    );
    expect(malformed.status).toBe(404);
    expect(db.queries).toEqual([]);
    expect(malformed.headers.get('cache-control')).toBe('private, no-store');
  });
});
