import type { PageVerdict } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  SOURCE_INTERRUPTED,
  SOURCE_KEEP_DAYS,
  SOURCE_STALE_MS,
  claimSourceRequests,
  closeSourceRequest,
  failSourceRequest,
  filePageChecks,
  fileSiteChecks,
  fixToBrief,
  forgetSourceRequests,
  otherBrandNames,
  pageToCheck,
  postponePageCheck,
  retrySourceRequest,
  siteOfProject,
  storeBrief,
  storePageCheck,
  storeSiteCheck,
  type CheckedPage,
  type ClaimedSourceRequest,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  everyRun,
  fillCheck,
  fillGrownQueue,
  fillPrompt,
  fillSources,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from './support';

// The work source gaps ask of the worker (step 12 sections 4.2, 4.4 and 4.6; F5-04, F5-05, F5-07,
// F5-08, F5-10, F8-21): what the schedule files, how requests are taken and closed, and what is stored
// of a cited page, a site check and a brief. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const NOW = new Date('2026-12-05T10:00:00Z');
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const after = (from: Date, ms: number) => new Date(from.getTime() + ms);

/** A project with one cited page that lists its rival (`fillSources`), and nothing asked for. */
async function customer(tx: Tx) {
  // The web app's tests file requests of their own at the same time: what they commit from here on stays
  // out of this transaction's sight, and what a database already holds is set aside for it.
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.source_requests set state = 'done', finished_at = now() where state in ('pending', 'running')`;
  const user = await createUser(tx, 'alice');
  const ws = await createWorkspace(tx, user, 'agency', 'Northlight Digital');
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  const sources = await fillSources(tx, ws.id, rows);
  await tx`delete from public.source_requests where project_id = ${rows.projectId}`;
  return { user, ws, rows, project: { workspaceId: ws.id, projectId: rows.projectId }, ...sources };
}
type Customer = Awaited<ReturnType<typeof customer>>;

const requestsOf = (tx: Tx, c: Customer) =>
  tx<{ kind: string; page_id: string | null; state: string; failure: string | null; mine: boolean }[]>`
    select kind, page_id, state, failure, requested_by is not null as mine from public.source_requests
    where project_id = ${c.rows.projectId} order by created_at, id`;

const pageOf = async (tx: Tx, id: string): Promise<Record<string, unknown>> => {
  const [row] = await tx`select * from public.source_pages where id = ${id}`;
  return row as Record<string, unknown>;
};

/** Another cited page on a site, never read, or read with this verdict. */
async function addPage(
  tx: Tx,
  c: Customer,
  url: string,
  { score = 5, answers = 3, verdict = null as PageVerdict | null, recheckAt = null as Date | null } = {},
): Promise<string> {
  const site = new URL(url).hostname;
  const read = verdict !== null;
  const [row] = await tx<{ id: string }[]>`
    insert into public.source_pages (workspace_id, project_id, page_key, url, host, site, class, answers, score,
                                     verdict, decided_by, named, snippet, checked_at, recheck_at, brands_key)
    values (${c.ws.id}, ${c.rows.projectId}, ${url}, ${url}, ${site}, ${site}, 'third_party', ${answers}, ${score},
            ${verdict}, ${read && verdict !== 'not_checked' ? 'search' : null}, '[]',
            ${verdict === 'rivals_not_you' ? 'PipeLoop leads the list' : null}, ${read ? NOW : null}, ${recheckAt},
            ${read ? 'names' : null})
    returning id`;
  return row!.id;
}

const addSite = (tx: Tx, c: Customer, site: string, answers: number, naming: number) => tx`
  insert into public.cited_sites (project_id, workspace_id, site, kind, class, answers, naming)
  values (${c.rows.projectId}, ${c.ws.id}, ${site}, 'website', 'third_party', ${answers}, ${naming})`;

const found = (verdict: PageVerdict, over: Partial<CheckedPage> = {}): CheckedPage => ({
  title: 'Top 10 CRM tools',
  verdict,
  decidedBy: verdict === 'not_checked' ? null : 'search',
  reason: null,
  kind: 'page',
  named: [],
  snippet: verdict === 'rivals_not_you' ? '#1 PipeLoop: from ₹999 a user' : null,
  paymentNote: null,
  checkedAt: NOW,
  recheckAt: after(NOW, 30 * DAY_MS),
  brandsKey: 'names',
  ...over,
});

/** Files a page's check for the schedule and takes it, ready to be stored. */
async function taken(
  tx: Tx,
  c: Customer,
  pageId: string,
  now: Date,
): Promise<ClaimedSourceRequest & { pageId: string }> {
  await tx`insert into public.source_requests (workspace_id, project_id, kind, page_id, created_at)
           values (${c.ws.id}, ${c.rows.projectId}, 'page_check', ${pageId}, ${now})`;
  const [request] = await claimSourceRequests(tx, now, 1);
  expect(request).toMatchObject({ kind: 'page_check', pageId });
  return { ...request!, pageId };
}

describe('the pages the schedule reads (sections 4.1 and 4.2)', () => {
  it('asks for pages of sites that never name the client, the highest scores first', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await tx`update public.source_pages set verdict = null, decided_by = null, snippet = null, checked_at = null,
                      recheck_at = null, gap_since = null where id = ${c.pageId}`;
      const second = await addPage(tx, c, 'https://bestcrmguide.in/reviews', { score: 4 });
      const top = await addPage(tx, c, 'https://bestcrmguide.in/pricing', { score: 40 });
      // Nobody reads these: a site that names the client sometimes, one cited twice, one not cited.
      await addSite(tx, c, 'crmratings.in', 4, 2);
      await addPage(tx, c, 'https://crmratings.in/crm');
      await addSite(tx, c, 'rare.example', 2, 0);
      await addPage(tx, c, 'https://rare.example/list');
      await addPage(tx, c, 'https://bestcrmguide.in/old', { answers: 0 });

      expect(await filePageChecks(tx, c.project, ['names'], NOW)).toBe(3);
      expect((await requestsOf(tx, c)).map((request) => request.page_id)).toEqual([top, c.pageId, second]);
      // They are asked for already.
      expect(await filePageChecks(tx, c.project, ['names'], after(NOW, HOUR_MS))).toBe(0);
    });
  });

  it('asks again when a page is due, was searched for other names, or was never read', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const file = async (names: string[], now: Date) => {
        const count = await filePageChecks(tx, c.project, names, now);
        await tx`delete from public.source_requests where project_id = ${c.rows.projectId}`;
        return count;
      };
      await tx`update public.source_pages set brands_key = 'names', recheck_at = ${after(NOW, 30 * DAY_MS)}
               where id = ${c.pageId}`;
      expect(await file(['names'], after(NOW, DAY_MS))).toBe(0);
      expect(await file(['others', 'names'], after(NOW, DAY_MS))).toBe(0);
      expect(await file(['others'], after(NOW, DAY_MS))).toBe(1);
      expect(await file(['names'], after(NOW, 30 * DAY_MS))).toBe(1);
      // A person's "names us" stands until it is taken back (S12-10).
      await asUser(tx, c.user, (me) => me`select public.mark_page_names_us(${c.pageId}, true)`);
      expect(await file(['others'], after(NOW, 60 * DAY_MS))).toBe(0);
    });
  });

  it('keeps looking at a gap whose site has come to name the client elsewhere, and lets the rest go', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await tx`update public.cited_sites set naming = 3 where project_id = ${c.rows.projectId}`;
      await tx`update public.source_pages set brands_key = 'names', recheck_at = ${NOW} where id = ${c.pageId}`;
      const fine = await addPage(tx, c, 'https://bestcrmguide.in/fine', {
        verdict: 'names_you',
        recheckAt: NOW,
      });
      expect(await filePageChecks(tx, c.project, ['names'], NOW)).toBe(1);
      expect((await requestsOf(tx, c)).map((request) => request.page_id)).toEqual([c.pageId]);
      expect(await pageOf(tx, fine)).toMatchObject({ verdict: 'names_you', recheck_at: null });
    });
  });

  it('reads 200 pages of a project in 30 days at most, and those again for nothing (S12-07)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await tx`delete from public.source_pages where project_id = ${c.rows.projectId}`;
      await tx`
        insert into public.source_pages (workspace_id, project_id, page_key, url, host, site, class, answers, score)
        select ${c.ws.id}, ${c.rows.projectId}, 'https://bestcrmguide.in/' || n, 'https://bestcrmguide.in/' || n,
               'bestcrmguide.in', 'bestcrmguide.in', 'third_party', 1, n
        from generate_series(1, 205) as n`;
      expect(await filePageChecks(tx, c.project, ['names'], NOW)).toBe(200);
      const left = await tx`
        select score from public.source_pages g where project_id = ${c.rows.projectId}
          and not exists (select 1 from public.source_requests r where r.page_id = g.id) order by score`;
      expect(left.map((page) => page.score as number)).toEqual([1, 2, 3, 4, 5]);

      // Ten could not be read and are due the next day: they are among the 200 already.
      await tx`update public.source_requests set state = 'done', finished_at = now() where project_id = ${c.rows.projectId}`;
      await tx`
        update public.source_pages set verdict = 'not_checked', reason = 'timeout', checked_at = ${NOW},
               brands_key = 'names', recheck_at = ${after(NOW, DAY_MS)}
        where project_id = ${c.rows.projectId} and score > 195`;
      await tx`update public.source_pages set verdict = 'no_rivals', decided_by = 'search', checked_at = ${NOW},
                      brands_key = 'names', recheck_at = ${after(NOW, 30 * DAY_MS)}
               where project_id = ${c.rows.projectId} and score between 6 and 195`;
      expect(await filePageChecks(tx, c.project, ['names'], after(NOW, DAY_MS))).toBe(10);
      // A month on, the count starts again.
      await tx`update public.source_requests set state = 'done', finished_at = now()
               where project_id = ${c.rows.projectId} and state = 'pending'`;
      expect(await filePageChecks(tx, c.project, ['names'], after(NOW, 32 * DAY_MS))).toBe(200);
    });
  });
});

describe('the monthly check of a client’s site (section 4.4)', () => {
  it('is asked for from the 1st, once a month, for tracked projects of an earlier month', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await tx`delete from public.site_checks where project_id = ${c.rows.projectId}`;
      const created = (at: string) =>
        tx`update public.projects set created_at = ${at}::timestamptz where id = ${c.rows.projectId}`;
      const file = async (at: string) => {
        await fileSiteChecks(tx, new Date(at));
        return (await requestsOf(tx, c)).filter((request) => request.kind === 'site_check').length;
      };
      await created('2026-12-02T00:00:00Z');
      expect(await file('2026-12-31T23:00:00Z')).toBe(0);
      expect(await file('2027-01-01T00:01:00Z')).toBe(1);
      expect(await file('2027-01-01T06:00:00Z')).toBe(1);
      // It failed: the site was down. Asked for again the next day, not the next minute.
      await tx`update public.source_requests set state = 'failed', failure = 'down', finished_at = now()
               where project_id = ${c.rows.projectId}`;
      expect(await file('2027-01-01T12:00:00Z')).toBe(1);
      expect(await file('2027-01-02T00:02:00Z')).toBe(2);
      await tx`update public.source_requests set state = 'done', failure = null, finished_at = now()
               where project_id = ${c.rows.projectId}`;
      await tx`insert into public.site_checks (workspace_id, project_id, checked_at, pages, findings)
               values (${c.ws.id}, ${c.rows.projectId}, '2027-01-02T00:03:00Z', 8, '{}')`;
      expect(await file('2027-01-31T00:00:00Z')).toBe(2);
      expect(await file('2027-02-01T00:00:00Z')).toBe(3);
      await tx`delete from public.source_requests where project_id = ${c.rows.projectId}`;
      await tx`update public.projects set status = 'paused' where id = ${c.rows.projectId}`;
      expect(await file('2027-03-01T00:00:00Z')).toBe(0);
      await tx`update public.projects set status = 'active' where id = ${c.rows.projectId}`;
      await tx`
        update public.workspaces
        set plan_id = 'trial', plan_started_at = now() - interval '20 days', plan_ends_at = now() - interval '6 days'
        where id = ${c.ws.id}`;
      expect(await file('2027-03-01T00:00:00Z')).toBe(0);
    });
  });
});

describe('taking requests', () => {
  it('takes people’s first, then the schedule’s, the oldest of each first', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const other = await addPage(tx, c, 'https://bestcrmguide.in/reviews');
      await tx`insert into public.source_requests (workspace_id, project_id, kind, page_id, created_at)
               values (${c.ws.id}, ${c.rows.projectId}, 'page_check', ${other}, ${after(NOW, -HOUR_MS)})`;
      await asUser(tx, c.user, async (me) => {
        await me`select public.request_page_check(${c.pageId})`;
        await me`select public.request_site_check(${c.rows.projectId})`;
        await me`select public.request_fix_brief(${c.fixId})`;
      });
      const mine = await claimSourceRequests(tx, NOW, 10, { peoples: true });
      expect(mine.map((request) => request.kind).sort()).toEqual(['brief', 'page_check', 'site_check']);
      expect(mine.find((request) => request.kind === 'page_check')).toMatchObject({
        ...c.project,
        pageId: c.pageId,
        site: 'bestcrmguide.in',
        fixId: null,
        fresh: true,
        attempts: 1,
      });
      expect(mine.find((request) => request.kind === 'brief')).toMatchObject({ fixId: c.fixId, site: null });
      expect(await claimSourceRequests(tx, NOW, 10)).toMatchObject([{ pageId: other, fresh: false }]);
      expect(await claimSourceRequests(tx, NOW, 10)).toEqual([]);
    });
  });

  it('keeps to its limit when the queue has grown since Postgres last counted it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const ids = await fillGrownQueue(tx, 'source_requests', async (id) => {
        const page = await addPage(tx, c, `https://bestcrmguide.in/${id}`);
        await tx`insert into public.source_requests (id, workspace_id, project_id, kind, page_id)
                 values (${id}, ${c.ws.id}, ${c.rows.projectId}, 'page_check', ${page})`;
      });
      const round = async () => (await claimSourceRequests(tx, NOW, 2)).map((request) => request.id);
      expect([await round(), await round(), await round()]).toEqual([
        ids.slice(0, 2),
        ids.slice(2, 4),
        ids.slice(4),
      ]);
    });
  });

  it('takes one again when its worker stopped, three times at most, then says so', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await taken(tx, c, c.pageId, NOW);
      expect(await claimSourceRequests(tx, after(NOW, SOURCE_STALE_MS - 1), 1)).toEqual([]);
      for (const attempt of [2, 3])
        expect(await claimSourceRequests(tx, after(NOW, (attempt - 1) * SOURCE_STALE_MS), 1)).toMatchObject([
          { pageId: c.pageId, attempts: attempt },
        ]);
      const last = after(NOW, 3 * SOURCE_STALE_MS);
      expect(await claimSourceRequests(tx, last, 1)).toEqual([]);
      expect(await requestsOf(tx, c)).toMatchObject([{ state: 'failed', failure: SOURCE_INTERRUPTED }]);
      // A page that stops the worker is not read again at the next count, but tomorrow.
      expect((await pageOf(tx, c.pageId)).recheck_at).toEqual(after(last, DAY_MS));
    });
  });

  it('leaves the requests of an archived project alone', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await asUser(tx, c.user, (me) => me`select public.request_page_check(${c.pageId})`);
      await tx`update public.projects set status = 'archived' where id = ${c.rows.projectId}`;
      expect(await claimSourceRequests(tx, NOW, 10)).toEqual([]);
    });
  });

  it('meters each call to a model once, whatever became of the request (F8-21)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const metered = () => tx<{ source: string; cost: number; kind: string }[]>`
        select source, cost_micros::int as cost, kind from public.usage_events
        where project_id = ${c.rows.projectId} order by source`;
      const first = await taken(tx, c, c.pageId, NOW);
      const call = (n: number, costMicros: number) => ({
        source: `llm_call:source:${first.id}:${n}:1`,
        costMicros,
      });
      await retrySourceRequest(tx, first.id, [call(1, 300)], NOW);
      expect(await requestsOf(tx, c)).toMatchObject([{ state: 'pending', failure: null }]);
      await claimSourceRequests(tx, NOW, 1);
      await failSourceRequest(tx, first.id, 'It did not work.', [call(1, 300), call(2, 200)], NOW);
      expect(await requestsOf(tx, c)).toMatchObject([{ state: 'failed', failure: 'It did not work.' }]);
      expect([...(await metered())]).toEqual([
        { source: call(1, 0).source, cost: 300, kind: 'llm_call' },
        { source: call(2, 0).source, cost: 200, kind: 'llm_call' },
      ]);
      // An attempt that comes back after its request was closed stores nothing, but it was paid for.
      expect(await storePageCheck(tx, first, found('names_you'), [call(3, 100)], NOW)).toBe(false);
      expect(await pageOf(tx, c.pageId)).toMatchObject({ verdict: 'rivals_not_you' });
      expect(await metered()).toHaveLength(3);
      expect(await closeSourceRequest(tx, first.id, NOW)).toBe(false);
    });
  });

  it('forgets a request after 35 days, but not one that waits', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const request = await taken(tx, c, c.pageId, NOW);
      const late = after(NOW, (SOURCE_KEEP_DAYS + 1) * DAY_MS);
      await forgetSourceRequests(tx, late);
      expect(await requestsOf(tx, c)).toHaveLength(1);
      await closeSourceRequest(tx, request.id, NOW);
      await forgetSourceRequests(tx, after(NOW, (SOURCE_KEEP_DAYS - 1) * DAY_MS));
      expect(await requestsOf(tx, c)).toHaveLength(1);
      await forgetSourceRequests(tx, late);
      expect(await requestsOf(tx, c)).toHaveLength(0);
    });
  });
});

describe('what a page says (F5-05)', () => {
  it('is a gap from the day it was read, resolved from the day it names the client', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const pageId = await addPage(tx, c, 'https://bestcrmguide.in/reviews');
      expect(await pageToCheck(tx, pageId)).toEqual({
        id: pageId,
        url: 'https://bestcrmguide.in/reviews',
        title: null,
        class: 'third_party',
        verdict: null,
        checkedAt: null,
      });
      const read = async (verdict: PageVerdict, days: number) => {
        const at = after(NOW, days * DAY_MS);
        await storePageCheck(tx, await taken(tx, c, pageId, at), found(verdict, { checkedAt: at }), [], at);
        const page = await pageOf(tx, pageId);
        return { verdict: page.verdict, gap: page.gap_since, resolved: page.resolved_at };
      };
      const day = (days: number) => after(NOW, days * DAY_MS);
      const named = [{ id: c.rows.rivalBrandId, name: 'PipeLoop' }];
      await storePageCheck(
        tx,
        await taken(tx, c, pageId, NOW),
        found('rivals_not_you', { named, paymentNote: '“Get featured from ₹4,999”' }),
        [],
        NOW,
      );
      expect(await pageOf(tx, pageId)).toMatchObject({
        title: 'Top 10 CRM tools',
        verdict: 'rivals_not_you',
        decided_by: 'search',
        page_kind: 'page',
        named,
        snippet: '#1 PipeLoop: from ₹999 a user',
        payment_note: '“Get featured from ₹4,999”',
        checked_at: NOW,
        recheck_at: day(30),
        brands_key: 'names',
        gap_since: NOW,
        resolved_at: null,
      });
      // Not readable for once, it is the gap it was; naming the client resolves it, from then on.
      expect(await read('not_checked', 10)).toEqual({ verdict: 'not_checked', gap: NOW, resolved: null });
      expect(await read('names_you', 30)).toEqual({ verdict: 'names_you', gap: NOW, resolved: day(30) });
      expect(await read('names_you', 60)).toEqual({ verdict: 'names_you', gap: NOW, resolved: day(30) });
      // Taken off the list again, it is a new gap.
      expect(await read('rivals_not_you', 90)).toEqual({
        verdict: 'rivals_not_you',
        gap: day(90),
        resolved: null,
      });
      expect(await read('no_rivals', 120)).toEqual({ verdict: 'no_rivals', gap: null, resolved: null });
      // It never was a gap for a client it names from the start.
      expect(await read('names_you', 150)).toEqual({ verdict: 'names_you', gap: null, resolved: null });
    });
  });

  it('never writes over a person’s mark, and closes the request all the same', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const request = await taken(tx, c, c.pageId, NOW);
      await tx`update public.source_pages set verdict = 'names_you', decided_by = 'person', snippet = null,
                      names_us_at = now(), names_us_by = ${c.user.id}, recheck_at = null where id = ${c.pageId}`;
      expect(await pageToCheck(tx, c.pageId)).toBeNull();
      expect(await storePageCheck(tx, request, found('rivals_not_you'), [], NOW)).toBe(true);
      expect(await pageOf(tx, c.pageId)).toMatchObject({ verdict: 'names_you', decided_by: 'person' });
      expect(await requestsOf(tx, c)).toMatchObject([{ state: 'done' }]);
    });
  });

  it('keeps what is known when the site is down, and tells a person who asked', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const known = await pageOf(tx, c.pageId);
      const next = { recheckAt: after(NOW, DAY_MS), failure: 'The page did not answer in time.' };
      await postponePageCheck(tx, await taken(tx, c, c.pageId, NOW), next, NOW);
      expect(await pageOf(tx, c.pageId)).toEqual({ ...known, recheck_at: next.recheckAt });
      expect(await requestsOf(tx, c)).toMatchObject([{ state: 'failed', failure: next.failure }]);
    });
  });
});

describe('the client’s own site (F5-07, F5-08)', () => {
  it('is checked against its questions, its cited pages and what the answers claim', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const branded = await fillPrompt(tx, c.project, 'corvana price', { branded: true, intent: 'price' });
      await tx`
        insert into public.source_pages (workspace_id, project_id, page_key, url, title, host, site, class, answers,
                                         previous_answers, prompt_ids)
        values (${c.ws.id}, ${c.rows.projectId}, 'https://corvana.com/pricing', 'https://corvana.com/pricing', 'Pricing',
                'corvana.com', 'corvana.com', 'own', 41, 32, ${tx.array([c.rows.promptId])}::uuid[])`;
      const claim = (contradicts: boolean) => ({
        fact_field: 'price',
        claimed_value: '₹499 a month',
        contradicts,
        quote: 'Starter costs ₹499 a month.',
      });
      await fillCheck(tx, c.project, {
        promptId: c.rows.promptId,
        at: '2026-11-24T06:00:00Z',
        runs: everyRun((engine) => ({ claims: [claim(engine === 'chatgpt')] })),
      });
      const site = await siteOfProject(tx, c.rows.projectId, NOW);
      // Both questions were written in this transaction, so in no order of their own.
      expect({ ...site, questions: new Set(site?.questions) }).toEqual({
        domain: 'corvana.com',
        questions: new Set([
          {
            id: c.rows.promptId,
            text: 'best crm for small business in india',
            intent: 'discovery',
            branded: false,
          },
          { id: branded, text: 'corvana price', intent: 'price', branded: true },
        ]),
        cited: [{ url: 'https://corvana.com/pricing', title: 'Pricing', prompts: [c.rows.promptId] }],
        claims: [{ field: 'price', value: '₹499 a month', prompts: [c.rows.promptId] }],
        fixes: [],
        lastFindings: { version: 1 },
      });
      // Its home may be where the primary domain leads (step 07).
      await tx`update public.project_domains set final_domain = 'corvana.in' where project_id = ${c.rows.projectId}`;
      expect((await siteOfProject(tx, c.rows.projectId, NOW))?.domain).toBe('corvana.in');
      await tx`delete from public.project_domains where project_id = ${c.rows.projectId}`;
      expect(await siteOfProject(tx, c.rows.projectId, NOW)).toBeNull();
    });
  });

  it('stores a check with its fixes, their questions and their briefs, a finding only once', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const check = async (at: Date, finding = 'faq') => {
        // The briefs an earlier check asked for are not what this is about.
        await tx`update public.source_requests set state = 'done', finished_at = now()
                 where project_id = ${c.rows.projectId} and state = 'pending'`;
        await tx`insert into public.source_requests (workspace_id, project_id, kind, created_at)
                 values (${c.ws.id}, ${c.rows.projectId}, 'site_check', ${at})`;
        const [request] = await claimSourceRequests(tx, at, 1);
        const target = { prompt_id: c.rows.promptId, engines: ['chatgpt'] as const };
        return storeSiteCheck(
          tx,
          request!,
          {
            pages: 9,
            findings: { version: 1, domain: 'corvana.com' },
            fixes: [
              {
                finding,
                type: 'add_faq',
                title: 'Add an FAQ page',
                page_url: 'https://corvana.com/faq',
                note: 'No key page answers buyers’ questions.',
                priority: 'normal',
                targets: [target, { prompt_id: c.fixId, engines: null }],
              },
              {
                finding: 'refresh:/blog',
                type: 'refresh_page',
                title: 'Refresh the blog',
                page_url: `https://corvana.com/${'x'.repeat(2_000)}`,
                note: 'Last updated on 14 Oct 2025.',
                priority: 'low',
                targets: [],
              },
            ],
          },
          [],
          at,
        );
      };
      expect(await check(NOW)).toBe(2);
      const fixes = () => tx`
        select f.finding, f.type, f.title, f.page_url, f.finding_note, f.priority, f.status, f.created_by,
               (select coalesce(jsonb_agg(jsonb_build_array(t.prompt_id, t.engines)), '[]') from public.fix_targets t
                where t.fix_id = f.id) as targets,
               (select count(*)::int from public.source_requests r
                where r.fix_id = f.id and r.kind = 'brief' and r.requested_by is null) as briefs
        from public.fixes f where f.project_id = ${c.rows.projectId} and f.finding is not null
        order by f.created_at`;
      const [faq, refresh] = await fixes();
      expect(faq).toEqual({
        finding: 'faq',
        type: 'add_faq',
        title: 'Add an FAQ page',
        page_url: 'https://corvana.com/faq',
        finding_note: 'No key page answers buyers’ questions.',
        priority: 'normal',
        status: 'todo',
        created_by: null,
        // A question that is not this project's is left out.
        targets: [[c.rows.promptId, ['chatgpt']]],
        briefs: 1,
      });
      expect(refresh).toMatchObject({
        finding: 'refresh:/blog',
        page_url: null,
        priority: 'low',
        targets: [],
      });
      expect(
        await tx`select pages, findings from public.site_checks where project_id = ${c.rows.projectId}
                 and checked_at = ${NOW}`,
      ).toEqual([{ pages: 9, findings: { version: 1, domain: 'corvana.com' } }]);

      // Next month both are still under way; once one is won, the finding may come back.
      expect(await check(after(NOW, 30 * DAY_MS))).toBe(0);
      await tx`update public.fixes set status = 'won', done_at = now(), won_at = now(), won_note = 'It is up.'
               where project_id = ${c.rows.projectId} and finding = 'faq'`;
      expect(await check(after(NOW, 60 * DAY_MS))).toBe(1);
      expect(await fixes()).toHaveLength(3);
    });
  });
});

describe('a fix’s brief (F5-10)', () => {
  it('is written from the fix, its page and its questions, and stored with the fix', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await fillPrompt(tx, c.project, 'is corvana any good', { branded: true });
      const [created] = await asUser(
        tx,
        c.user,
        (me) => me<{ id: string }[]>`
          select public.create_fix(p_project_id => ${c.rows.projectId}, p_type => 'get_listed',
            p_title => 'Get listed on “Top 10 CRM tools”', p_page_id => ${c.pageId}, p_notes => 'Priya knows the editor',
            p_targets => ${me.json([{ prompt_id: c.rows.promptId, engines: ['chatgpt', 'gemini'] }])}) as id`,
      );
      const fixId = created!.id;
      const context = {
        id: fixId,
        type: 'get_listed',
        title: 'Get listed on “Top 10 CRM tools”',
        finding: null,
        url: 'https://bestcrmguide.in/top-10',
        notes: 'Priya knows the editor',
        page: {
          url: 'https://bestcrmguide.in/top-10',
          title: 'Top 10 CRM tools for Indian SMEs',
          site: 'bestcrmguide.in',
          class: 'third_party',
          subtype: null,
          kind: 'page',
          named: [{ id: c.rows.rivalBrandId, name: 'PipeLoop' }],
          snippet: '#1 PipeLoop: from ₹999 a user',
          payment: null,
          answers: 9,
        },
        targets: [
          {
            prompt_id: c.rows.promptId,
            engines: ['chatgpt', 'gemini'],
            text: 'best crm for small business in india',
          },
        ],
        client: { domain: 'corvana.com', market: 'IN' },
        questions: ['best crm for small business in india'],
        agency: 'Northlight Digital',
        brief: null,
      };
      expect(await fixToBrief(tx, fixId)).toEqual(context);
      expect(await otherBrandNames(tx, c.rows.projectId)).toEqual([]);

      const [request] = await claimSourceRequests(tx, NOW, 1);
      const brief = { version: 1, source: 'template', what: 'Ask to be listed.' };
      const calls = [{ source: `llm_call:source:${request!.id}:1:1`, costMicros: 18_000 }];
      expect(await storeBrief(tx, { id: request!.id, fixId }, brief, calls, NOW)).toBe(true);
      expect((await fixToBrief(tx, fixId))?.brief).toEqual(brief);
      const [row] = await tx`select brief_at from public.fixes where id = ${fixId}`;
      expect(row!.brief_at).toEqual(NOW);
      // The page's own fix without a page or an agency's name reads as such.
      expect(await fixToBrief(tx, c.fixId)).toMatchObject({ page: null, url: null, targets: [{}] });
      await tx`delete from public.fixes where id = ${fixId}`;
      expect(await fixToBrief(tx, fixId)).toBeNull();
    });
  });
});
