import { DataForSeoError, MemoryRawStore, type DfsTask } from '@cq/adapters';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  fillAnswerLink,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { SCREENSHOT_FAILURES, screenshotsJob, type ScreenshotDeps } from '../src/screenshots/screenshots';
import { quiet } from './harness';

// The screenshot job against the database (step 09 section 4.3): requests filed as the web app
// files them, DataForSEO and its image storage faked (no test calls the live API), the image kept
// in memory. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const HOUR = 3_600_000;
const IMAGE = 'https://api.dataforseo.com/cdn/s/66fd833b-12ba-4e78-af23-ad3e436bb839';
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
]);

const ok = (image = IMAGE): DfsTask => ({
  status_code: 20000,
  status_message: 'Ok.',
  cost: 0.004,
  result: [{ items_count: 1, items: [{ image }] }],
});

/** DataForSEO, scripted: one answer (or error) per call, each call recorded. */
function fakeDataForSeo(answers: Array<DfsTask | Error>) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      screenshot(providerTaskId: string): Promise<DfsTask> {
        calls.push(providerTaskId);
        const next = answers.shift();
        if (!next) return Promise.reject(new Error('no more answers'));
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      },
    },
  };
}

/** DataForSEO's image storage: the PNG at IMAGE, anything else not found. */
function fakeImages(body: Uint8Array = PNG) {
  const reads: string[] = [];
  const fetch = ((url: string | URL | Request, init?: RequestInit) => {
    const address = url instanceof Request ? url.url : url.toString();
    reads.push(address);
    expect(init?.redirect).toBe('error');
    return Promise.resolve(
      address === IMAGE ? new Response(new Blob([new Uint8Array(body)])) : new Response('', { status: 404 }),
    );
  }) as typeof globalThis.fetch;
  return { fetch, reads };
}

async function start(tx: Tx) {
  // Requests a local database already holds are set aside for this transaction.
  await tx`update public.screenshots set state = 'failed', failure = 'set aside' where state in ('pending', 'running')`;
  const [row] = await tx<{ now: Date }[]>`select now() as now`;
  let now = row!.now;
  const priya = await createUser(tx, 'priya');
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital');
  const rows = await fillWorkspace(tx, priya, ws.id, { invite: false });
  /** A Google answer, and a member's request for its screenshot as the web app files it. */
  const requested = async (engine: 'ai_overview' | 'ai_mode' = 'ai_overview') => {
    const link = await fillAnswerLink(tx, ws.id, rows, { engine, postedAt: new Date(now.getTime() - HOUR) });
    const [shot] = await asUser(
      tx,
      priya,
      (as) => as<{ id: string }[]>`
      insert into public.screenshots (workspace_id, project_id, link_id)
      values (${ws.id}, ${rows.projectId}, ${link.linkId}) returning id`,
    );
    return { ...link, id: shot!.id };
  };
  const deps = (over: Partial<ScreenshotDeps>): ScreenshotDeps => ({
    db: tx,
    dataforseo: null,
    store: new MemoryRawStore(),
    fetch: fakeImages().fetch,
    paused: () => Promise.resolve(false),
    now: () => now,
    log: quiet,
    ...over,
  });
  const state = async (id: string) => {
    const [shot] = await tx<
      {
        state: string;
        image_key: string | null;
        image_type: string | null;
        image_bytes: number | null;
        cost_micros: number;
        failure: string | null;
        attempts: number;
      }[]
    >`select state, image_key, image_type, image_bytes, cost_micros::int as cost_micros, failure, attempts
      from public.screenshots where id = ${id}`;
    return shot!;
  };
  const usage = (id: string) =>
    tx<{ cost_micros: number; source: string }[]>`
      select cost_micros::int as cost_micros, source from public.usage_events
      where source like ${`screenshot:${id}:%`} order by source`;
  return {
    ws,
    rows,
    requested,
    deps,
    state,
    usage,
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('the screenshot job (section 4.3)', () => {
  it('copies the image to our storage at once, and records what DataForSEO charged', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const t = await start(tx);
      const shot = await t.requested('ai_mode');
      const dataforseo = fakeDataForSeo([ok()]);
      const images = fakeImages();
      const store = new MemoryRawStore();
      const run = screenshotsJob(t.deps({ dataforseo: dataforseo.client, fetch: images.fetch, store }));

      expect(await run()).toEqual({ claimed: 1, done: 1, failed: 0 });
      expect(dataforseo.calls).toEqual([shot.providerTaskId]);
      expect(images.reads).toEqual([IMAGE]);
      const key = `screenshots/${t.ws.id}/${shot.id}.png`;
      expect(await store.getFile(key)).toEqual({ body: PNG, contentType: 'image/png' });
      expect(await t.state(shot.id)).toEqual({
        state: 'done',
        image_key: key,
        image_type: 'image/png',
        image_bytes: PNG.byteLength,
        cost_micros: 4000,
        failure: null,
        attempts: 1,
      });
      expect(await t.usage(shot.id)).toEqual([{ cost_micros: 4000, source: `screenshot:${shot.id}:1` }]);
      // Nothing is left to take.
      expect(await run()).toEqual({ claimed: 0, done: 0, failed: 0 });
      expect(dataforseo.calls).toHaveLength(1);
    });
  });

  it('calls nothing while submissions are paused or without DataForSEO’s login: requests wait', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const t = await start(tx);
      const shot = await t.requested();
      expect(await screenshotsJob(t.deps({ dataforseo: null }))()).toEqual({
        claimed: 0,
        done: 0,
        failed: 0,
      });
      const dataforseo = fakeDataForSeo([ok()]);
      const paused = screenshotsJob(
        t.deps({ dataforseo: dataforseo.client, paused: () => Promise.resolve(true) }),
      );
      expect(await paused()).toEqual({ claimed: 0, done: 0, failed: 0 });
      expect(dataforseo.calls).toEqual([]);
      expect((await t.state(shot.id)).state).toBe('pending');
    });
  });

  it('says why a screenshot could not be taken, metering only the calls DataForSEO answered', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const t = await start(tx);
      const refused = await t.requested();
      const elsewhere = await t.requested();
      const notImage = await t.requested();
      const dataforseo = fakeDataForSeo([
        { status_code: 40400, status_message: 'Not Found.', cost: 0, result: null },
        ok('https://attacker.example.com/s/1.png'),
        ok(),
      ]);
      const run = screenshotsJob(
        t.deps({
          dataforseo: dataforseo.client,
          fetch: fakeImages(new TextEncoder().encode('<html>')).fetch,
        }),
      );
      expect(await run()).toEqual({ claimed: 3, done: 0, failed: 3 });

      const failures = new Map(
        await Promise.all(
          [refused, elsewhere, notImage].map(async (shot) => [shot.id, await t.state(shot.id)] as const),
        ),
      );
      // Each call answered is one of the three, in an order the claim decides: read them as a set.
      expect(new Set([...failures.values()].map((shot) => shot.failure))).toEqual(
        new Set([
          'DataForSEO could not take it: Not Found (40400).',
          SCREENSHOT_FAILURES.noImage,
          SCREENSHOT_FAILURES.download,
        ]),
      );
      for (const shot of failures.values()) expect(shot).toMatchObject({ state: 'failed', image_key: null });
      const costs = (
        await Promise.all([refused, elsewhere, notImage].map((shot) => t.usage(shot.id)))
      ).flat();
      expect(costs.map((row) => row.cost_micros).sort((a, b) => a - b)).toEqual([0, 4000, 4000]);
    });
  });

  it('tries a call that got no answer once more, then gives up without a third charge', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const t = await start(tx);
      const shot = await t.requested();
      const lost = () => new DataForSeoError('No answer from DataForSEO', { outcomeUnknown: true });
      const dataforseo = fakeDataForSeo([lost(), lost(), ok()]);
      const run = screenshotsJob(t.deps({ dataforseo: dataforseo.client }));
      expect(await run()).toEqual({ claimed: 1, done: 0, failed: 0 });
      expect(await t.state(shot.id)).toMatchObject({ state: 'pending', attempts: 1 });
      expect(await run()).toEqual({ claimed: 1, done: 0, failed: 1 });
      expect(await t.state(shot.id)).toMatchObject({
        state: 'failed',
        attempts: 2,
        failure: SCREENSHOT_FAILURES.unanswered,
      });
      expect(dataforseo.calls).toHaveLength(2);
      expect(await t.usage(shot.id)).toEqual([]);
    });
  });

  it('asks nothing once DataForSEO no longer holds the page, or for an answer with no page', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const t = await start(tx);
      const late = await t.requested();
      // Filed in time, but its task was posted 7 days ago by the time the job looks.
      t.later(7 * 24 * HOUR);
      const dataforseo = fakeDataForSeo([]);
      expect(await screenshotsJob(t.deps({ dataforseo: dataforseo.client }))()).toEqual({
        claimed: 1,
        done: 0,
        failed: 1,
      });
      expect(await t.state(late.id)).toMatchObject({ state: 'failed', failure: SCREENSHOT_FAILURES.expired });
      expect(dataforseo.calls).toEqual([]);
      expect(await t.usage(late.id)).toEqual([]);
    });
  });
});
