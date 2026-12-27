import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claimScreenshots,
  failScreenshot,
  finishScreenshot,
  retryScreenshot,
  SCREENSHOT_INTERRUPTED,
  SCREENSHOT_STALE_MS,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  fillAnswerLink,
  fillGrownQueue,
  fillWorkspace,
  inRolledBackTransaction,
  type TestUser,
  type Tx,
} from './support';

// Screenshots on request (step 09 section 4.3; F3-12): what a member may ask for, as the database
// decides it, and the worker's side of a request. Google's engines only, within DataForSEO's 7 days
// (the offer ends an hour early), one live request per answer and 50 a month per workspace, failed
// ones apart. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DENIED = /permission denied/;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function customer(tx: Tx, name: string, workspace: string) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', workspace);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { user, ws, rows };
}

type Customer = Awaited<ReturnType<typeof customer>>;

/** The database's clock, which the offer is measured against. */
async function dbNow(tx: Tx): Promise<Date> {
  const [row] = await tx<{ now: Date }[]>`select now() as now`;
  return row!.now;
}

interface Offer {
  offer_ends: string | null;
  open: boolean;
  used: number;
  cap: number;
  price_micros: number;
  currency: string;
  latest: { id: string; state: string; failure: string | null } | null;
}

const offer = (tx: Tx, user: TestUser, linkId: string) =>
  asUser(tx, user, async (as) => {
    const [row] = await as<{ offer: Offer | null }[]>`select public.answer_screenshot(${linkId}) as offer`;
    return row!.offer;
  });

/** Files a request as the web app does, with the member's own session; the database's refusal, if any. */
const request = (tx: Tx, c: Customer, linkId: string, as: TestUser = c.user) =>
  asUser(
    tx,
    as,
    (sp) => sp`
    insert into public.screenshots (workspace_id, project_id, link_id)
    values (${c.ws.id}, ${c.rows.projectId}, ${linkId})`,
  ).then(
    () => null,
    (error: unknown) => error as postgres.PostgresError,
  );

describe('what a member may ask for (section 4.3)', () => {
  it('offers Google’s answers while DataForSEO holds their task, and nothing else', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const now = await dbNow(tx);
      const at = (ago: number) => new Date(now.getTime() - ago);
      const link = (options: Parameters<typeof fillAnswerLink>[3]) =>
        fillAnswerLink(tx, alice.ws.id, alice.rows, options).then((made) => made.linkId);
      const overview = await link({ engine: 'ai_overview', postedAt: at(HOUR) });
      const mode = await link({ engine: 'ai_mode', postedAt: at(6 * DAY + 22 * HOUR) });
      const noOverview = await link({ engine: 'ai_overview', status: 'no_ai_overview', postedAt: at(HOUR) });
      const closing = await link({ engine: 'ai_mode', postedAt: at(6 * DAY + 23 * HOUR + 30 * 60_000) });
      const chatgpt = await link({ engine: 'chatgpt', postedAt: at(HOUR) });
      const gemini = await link({ engine: 'gemini', postedAt: at(HOUR) });
      const noAnswer = await link({ engine: 'ai_mode', status: 'no_answer', postedAt: at(HOUR) });

      // Open until an hour before DataForSEO's 7 days from posting run out.
      const first = await offer(tx, alice.user, overview);
      expect(first).toEqual({
        offer_ends: expect.any(String) as string,
        open: true,
        used: 0,
        cap: 50,
        price_micros: 4000,
        currency: 'USD',
        latest: null,
      });
      expect(new Date(first!.offer_ends!).getTime()).toBe(at(HOUR).getTime() + 7 * DAY - HOUR);
      expect((await offer(tx, alice.user, mode))?.open).toBe(true);
      expect((await offer(tx, alice.user, noOverview))?.open).toBe(true);
      // Half an hour from DataForSEO's limit: the offer has ended, and says when.
      expect(await offer(tx, alice.user, closing)).toMatchObject({
        open: false,
        offer_ends: expect.any(String) as string,
      });
      // ChatGPT and Gemini come from the LLM scraper, which has no screenshots; a run with no answer
      // has no page.
      for (const none of [chatgpt, gemini, noAnswer])
        expect(await offer(tx, alice.user, none)).toMatchObject({ offer_ends: null, open: false });

      expect(await request(tx, alice, overview)).toBeNull();
      expect(await request(tx, alice, mode)).toBeNull();
      expect(await request(tx, alice, noOverview)).toBeNull();
      expect((await request(tx, alice, closing))?.hint).toBe('screenshot_window');
      for (const none of [chatgpt, gemini, noAnswer])
        expect((await request(tx, alice, none))?.hint).toBe('screenshot_not_offered');
      // One live request per answer, however it is asked.
      expect((await request(tx, alice, overview))?.hint).toBe('screenshot_requested');

      const [row] = await tx<
        { state: string; requested_by: string; attempts: number; cost_micros: number }[]
      >`
        select state, requested_by, attempts, cost_micros::int as cost_micros from public.screenshots
        where link_id = ${overview}`;
      expect(row).toEqual({ state: 'pending', requested_by: alice.user.id, attempts: 0, cost_micros: 0 });
      expect(await offer(tx, alice.user, overview)).toMatchObject({
        used: 3,
        latest: { state: 'pending', failure: null },
      });

      // A failed request can be asked again while the offer lasts.
      await tx`update public.screenshots set state = 'failed', failure = 'DataForSEO did not answer.'
               where link_id = ${overview}`;
      expect(await offer(tx, alice.user, overview)).toMatchObject({
        used: 2,
        latest: { state: 'failed', failure: 'DataForSEO did not answer.' },
      });
      expect(await request(tx, alice, overview)).toBeNull();
    });
  });

  it('takes 50 a month per workspace, last month’s and failed ones apart', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const links: string[] = [];
      for (let index = 0; index < 51; index++)
        links.push((await fillAnswerLink(tx, alice.ws.id, alice.rows)).linkId);
      // Fifty already taken this month, written as the worker writes (no session, so no checks).
      for (const linkId of links.slice(0, 50)) {
        await tx`
          insert into public.screenshots (workspace_id, project_id, link_id, state, image_key, image_type, image_bytes)
          values (${alice.ws.id}, ${alice.rows.projectId}, ${linkId}, 'done', ${`screenshots/${alice.ws.id}/${linkId}.png`},
                  'image/png', 1000)`;
      }
      const last = links[50]!;
      const refused = await request(tx, alice, last);
      expect(refused?.hint).toBe('screenshot_cap');
      expect(JSON.parse(refused?.detail ?? '{}')).toEqual({ limit: 50 });
      expect(await offer(tx, alice.user, last)).toMatchObject({ used: 50, cap: 50, open: true });

      // Another workspace counts its own.
      const theirs = await fillAnswerLink(tx, bob.ws.id, bob.rows);
      expect(await request(tx, bob, theirs.linkId)).toBeNull();

      // One of them from last month (UTC) no longer counts.
      await tx`
        update public.screenshots
        set requested_at = date_trunc('month', now() at time zone 'utc') at time zone 'utc' - interval '1 second'
        where link_id = ${links[0]!}`;
      expect(await request(tx, alice, last)).toBeNull();
      expect((await request(tx, alice, links[0]!))?.hint).toBe('screenshot_requested');
    });
  });

  it('keeps each workspace’s requests to itself, and their cost to the worker', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const { linkId } = await fillAnswerLink(tx, alice.ws.id, alice.rows);
      expect(await request(tx, alice, linkId)).toBeNull();

      // Bob sees nothing of Alice's answer, and cannot ask for it, in his workspace or hers.
      expect(await offer(tx, bob.user, linkId)).toBeNull();
      expect((await request(tx, bob, linkId))?.hint).toBe('screenshot_not_offered');
      expect((await request(tx, alice, linkId, bob.user))?.code).toBe('42501');
      expect(
        await asUser(tx, bob.user, (as) => as`select id from public.screenshots where link_id = ${linkId}`),
      ).toEqual([]);

      // Alice reads her request, but neither sets what is the database's nor reads its cost.
      const mine = await asUser(tx, alice.user, (as) => as`select state from public.screenshots`);
      expect(mine).toEqual([{ state: 'pending' }]);
      await expect(
        asUser(tx, alice.user, (as) => as`select cost_micros from public.screenshots`),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(tx, alice.user, (as) => as`update public.screenshots set state = 'done'`),
      ).rejects.toThrow(DENIED);
      await expect(asUser(tx, alice.user, (as) => as`delete from public.screenshots`)).rejects.toThrow(
        DENIED,
      );
      const other = (await fillAnswerLink(tx, alice.ws.id, alice.rows)).linkId;
      await expect(
        asUser(
          tx,
          alice.user,
          (as) => as`
          insert into public.screenshots (workspace_id, project_id, link_id, state, image_key, image_type, image_bytes)
          values (${alice.ws.id}, ${alice.rows.projectId}, ${other}, 'done', 'screenshots/x.png', 'image/png', 1)`,
        ),
      ).rejects.toThrow(DENIED);

      // The anon key gets nothing.
      await expect(asAnon(tx, (as) => as`select public.answer_screenshot(${linkId})`)).rejects.toThrow(
        DENIED,
      );
      await expect(asAnon(tx, (as) => as`select id from public.screenshots`)).rejects.toThrow(DENIED);
    });
  });
});

describe('the worker’s side of a request (section 4.3)', () => {
  it('claims requests with their task, records the image and meters each call once', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      // Requests a local database already holds are set aside for this transaction.
      await tx`update public.screenshots set state = 'failed', failure = 'set aside' where state in ('pending', 'running')`;
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const now = await dbNow(tx);
      const posted = new Date(now.getTime() - HOUR);
      const taken = await fillAnswerLink(tx, alice.ws.id, alice.rows, {
        engine: 'ai_mode',
        postedAt: posted,
      });
      const refused = await fillAnswerLink(tx, alice.ws.id, alice.rows, { postedAt: posted });
      const lost = await fillAnswerLink(tx, alice.ws.id, alice.rows, { postedAt: posted });
      for (const link of [taken, refused, lost]) expect(await request(tx, alice, link.linkId)).toBeNull();

      // Filed in one transaction, the three share a time: they are taken oldest first, then by id.
      const claimed = await claimScreenshots(tx, now, 5);
      const byTask = new Map(claimed.map((shot) => [shot.providerTaskId, shot]));
      expect(claimed).toHaveLength(3);
      expect(byTask.get(taken.providerTaskId)).toMatchObject({
        engine: 'ai_mode',
        attempts: 1,
        workspaceId: alice.ws.id,
        projectId: alice.rows.projectId,
      });
      expect(byTask.get(taken.providerTaskId)?.postedAt?.getTime()).toBe(posted.getTime());
      expect(byTask.get(refused.providerTaskId)).toMatchObject({ engine: 'ai_overview', attempts: 1 });
      expect(byTask.get(lost.providerTaskId)).toMatchObject({ engine: 'ai_overview', attempts: 1 });
      expect(claimed.map((shot) => shot.id)).toEqual(claimed.map((shot) => shot.id).sort());
      expect(await claimScreenshots(tx, now, 5)).toEqual([]);
      const first = byTask.get(taken.providerTaskId);
      const second = byTask.get(refused.providerTaskId);
      const third = byTask.get(lost.providerTaskId);

      const image = {
        key: `screenshots/${alice.ws.id}/${first!.id}.png`,
        type: 'image/png' as const,
        bytes: 2048,
      };
      const call = { costMicros: 4000, source: `screenshot:${first!.id}:1` };
      expect(await finishScreenshot(tx, first!.id, image, call, now)).toBe(true);
      // Written once: a second finish changes nothing and meters nothing more.
      expect(await finishScreenshot(tx, first!.id, image, call, now)).toBe(false);
      await failScreenshot(
        tx,
        second!.id,
        'DataForSEO could not take it: Not Found (40400).',
        {
          costMicros: 0,
          source: `screenshot:${second!.id}:1`,
        },
        now,
      );
      await retryScreenshot(tx, third!.id);

      const rows = await tx<
        {
          id: string;
          state: string;
          image_key: string | null;
          image_bytes: number | null;
          cost_micros: number;
          failure: string | null;
        }[]
      >`select id, state, image_key, image_bytes, cost_micros::int as cost_micros, failure from public.screenshots
        where workspace_id = ${alice.ws.id}`;
      const byId = new Map(rows.map(({ id, ...rest }) => [id, rest]));
      expect([first!.id, second!.id, third!.id].map((id) => byId.get(id))).toEqual([
        { state: 'done', image_key: image.key, image_bytes: 2048, cost_micros: 4000, failure: null },
        {
          state: 'failed',
          image_key: null,
          image_bytes: null,
          cost_micros: 0,
          failure: 'DataForSEO could not take it: Not Found (40400).',
        },
        { state: 'pending', image_key: null, image_bytes: null, cost_micros: 0, failure: null },
      ]);
      const usage = await tx<{ kind: string; cost_micros: number; source: string; project_id: string }[]>`
        select kind, cost_micros::int as cost_micros, source, project_id from public.usage_events
        where workspace_id = ${alice.ws.id} and kind = 'screenshot' order by source`;
      expect(usage).toHaveLength(2);
      expect(usage).toEqual(
        expect.arrayContaining([
          { kind: 'screenshot', cost_micros: 4000, source: call.source, project_id: alice.rows.projectId },
          {
            kind: 'screenshot',
            cost_micros: 0,
            source: `screenshot:${second!.id}:1`,
            project_id: alice.rows.projectId,
          },
        ]),
      );
      // The member sees it taken, not its cost.
      expect(await offer(tx, alice.user, taken.linkId)).toMatchObject({ latest: { state: 'done' } });
    });
  });

  it('puts an image down for removal when its workspace was deleted meanwhile', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const now = await dbNow(tx);
      const { linkId } = await fillAnswerLink(tx, alice.ws.id, alice.rows, {
        postedAt: new Date(now.getTime() - HOUR),
      });
      expect(await request(tx, alice, linkId)).toBeNull();
      const [shot] = await tx<{ id: string }[]>`
        select id from public.screenshots where workspace_id = ${alice.ws.id}`;
      await tx`delete from public.workspaces where id = ${alice.ws.id}`;
      const key = `screenshots/${alice.ws.id}/${shot!.id}.png`;
      const image = { key, type: 'image/png' as const, bytes: 2048 };
      const call = { costMicros: 4000, source: `screenshot:${shot!.id}:1` };
      expect(await finishScreenshot(tx, shot!.id, image, call, now)).toBe(false);
      expect(await tx`select 1 from private.files_to_delete where key = ${key}`).toHaveLength(1);
    });
  });

  it('keeps to its limit when the queue has grown since Postgres last counted it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      // What other suites commit from here on stays out of this transaction's sight.
      await tx`set transaction isolation level repeatable read`;
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const ids = await fillGrownQueue(tx, 'screenshots', async (id) => {
        const { linkId } = await fillAnswerLink(tx, alice.ws.id, alice.rows);
        await tx`insert into public.screenshots (id, workspace_id, project_id, link_id)
                 values (${id}, ${alice.ws.id}, ${alice.rows.projectId}, ${linkId})`;
      });
      const now = await dbNow(tx);
      const round = async () => (await claimScreenshots(tx, now, 2)).map((shot) => shot.id);
      expect([await round(), await round(), await round()]).toEqual([
        ids.slice(0, 2),
        ids.slice(2, 4),
        ids.slice(4),
      ]);
    });
  });

  it('takes an interrupted request again once, then says it was interrupted', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await tx`update public.screenshots set state = 'failed', failure = 'set aside' where state in ('pending', 'running')`;
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const now = await dbNow(tx);
      const { linkId } = await fillAnswerLink(tx, alice.ws.id, alice.rows);
      expect(await request(tx, alice, linkId)).toBeNull();

      expect((await claimScreenshots(tx, now, 5)).map((shot) => shot.attempts)).toEqual([1]);
      // Its worker stopped: a while later it is taken again, with its second attempt.
      expect(await claimScreenshots(tx, new Date(now.getTime() + 60_000), 5)).toEqual([]);
      const later = new Date(now.getTime() + SCREENSHOT_STALE_MS + 1000);
      expect((await claimScreenshots(tx, later, 5)).map((shot) => shot.attempts)).toEqual([2]);
      // Stopped again: no third call, which DataForSEO would charge.
      const latest = new Date(later.getTime() + SCREENSHOT_STALE_MS + 1000);
      expect(await claimScreenshots(tx, latest, 5)).toEqual([]);
      const [row] = await tx<{ state: string; failure: string }[]>`
        select state, failure from public.screenshots where link_id = ${linkId}`;
      expect(row).toEqual({ state: 'failed', failure: SCREENSHOT_INTERRUPTED });
    });
  });
});
