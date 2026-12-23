import { botUserAgent } from '@cq/core';
import { claimSourceRequests, computeMetricWeek, requestMetricWeeks } from '@cq/db/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  everyRun,
  fillCheck,
  fillPrompt,
  fillWorkspace,
  inRolledBackTransaction,
  webCitation,
  type Tx,
} from '@cq/db/testing';
import { readFixBrief, readSiteFindings } from '@cq/source-gaps';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { NO_MODELS, type ExtractionModels } from '../src/extract/project';
import type { PageStore } from '../src/fetcher/fetcher';
import { databasePageStore } from '../src/fetcher/store';
import type { SourceDeps } from '../src/sources/deps';
import { SOURCE_FAILURES, countSources, sourceWorkJob } from '../src/sources/sources';
import { quiet } from './harness';
import { SourceModel, type SourceAnswers } from './source-model';
import { html, site, text, type Handler, type TestSite } from './test-site';

// Source gaps and fixes through the worker (step 12 sections 4.1 to 4.7; F5-01 to F5-15, F8-21), from
// stored answers to the list: a rival's page read with the real fetcher from a local site, the client's
// own site checked, the briefs written. Fake models, the local Supabase database, and every test in a
// transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DAY_MS = 86_400_000;
const NOW = new Date('2026-12-05T10:00:00Z');

const page = (title: string, body: string, headers: Record<string, string> = {}): Handler =>
  html(
    `<html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`,
    200,
    headers,
  );

const LIST = page(
  'Top 10 CRM tools for Indian SMEs',
  `<p>We compared ten tools for small teams in India, by price and support.</p>
   <h2>1. PipeLoop</h2><p>PipeLoop is best for WhatsApp-first teams, from ₹999 a user.</p>
   <h2>2. Ledgerly</h2><p>Ledgerly suits accountants who also sell.</p>`,
);

const both = (model: SourceModel): ExtractionModels => ({ current: model, byProvider: { anthropic: model } });

/** A client with one question that a rival wins; other projects are out of the way. */
async function start(
  tx: Tx,
  options: {
    /** What the models answer; null for a worker without a model. */
    readonly answers?: SourceAnswers | null;
    readonly store?: PageStore;
    /** Its site was checked this month, so the schedule asks for its cited pages only. */
    readonly siteChecked?: boolean;
  } = {},
) {
  // What other suites commit from here on stays out of this transaction's sight.
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.source_requests set state = 'done', finished_at = now() where state in ('pending', 'running')`;
  await tx`update public.projects set status = 'archived' where status <> 'archived'`;
  const user = await createUser(tx, 'priya');
  const ws = await createWorkspace(tx, user, 'agency', 'Northlight Digital');
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  await tx`update public.projects set created_at = '2026-11-02T00:00:00Z' where id = ${rows.projectId}`;
  const project = { workspaceId: ws.id, projectId: rows.projectId };
  if (options.siteChecked !== false)
    await tx`insert into public.site_checks (workspace_id, project_id, checked_at, pages, findings)
             values (${ws.id}, ${rows.projectId}, '2026-12-01T00:05:00Z', 9, '{}')`;
  const model = new SourceModel(options.answers ?? {});
  let now = NOW;
  let home = 'http://127.0.0.1:9/';
  const deps: SourceDeps = {
    db: tx,
    fetcher: {
      store: options.store ?? databasePageStore(tx),
      userAgent: botUserAgent('https://app.citequotient.com'),
      contentParsing: null,
      contentParsingPaused: () => Promise.resolve(false),
      now: () => now,
      log: quiet,
      timeoutMs: 1_000,
      allowAddress: () => true,
    },
    resolve: () => Promise.resolve('resolves'),
    models: options.answers === null ? NO_MODELS : both(model),
    now: () => now,
    log: { info: () => undefined, warn: () => undefined },
    homeOf: () => home,
  };
  const work = sourceWorkJob(deps);
  return {
    user,
    rows,
    project,
    model,
    deps,
    /** The client's own site. */
    homeIs: (corvana: TestSite) => {
      home = `${corvana.origin}/`;
    },
    at: (days: number) => {
      now = new Date(NOW.getTime() + days * DAY_MS);
    },
    count: () => countSources(deps),
    work,
    /** Works until nothing waits: runs take the requests that are due then. */
    workOff: async () => {
      const runs = [];
      for (let run = await work(); run.claimed > 0; run = await work()) runs.push(run);
      return runs;
    },
    /** A closed check of the question, every answer naming the rival and citing these pages. */
    answer: async (at: string, ...urls: string[]) => {
      await fillCheck(tx, project, {
        promptId: rows.promptId,
        at: `${at}T06:00:00Z`,
        runs: everyRun(() => ({
          names: [{ brand_id: rows.rivalBrandId, name: 'PipeLoop', role: 'rival' }],
          cites: urls.map((url) => webCitation(url)),
        })),
      });
      await settle(tx, project, now);
    },
    cited: async (url: string) => {
      const [row] = await tx`
        select * from public.source_pages where project_id = ${rows.projectId} and url = ${url}`;
      return row as Record<string, unknown>;
    },
    requests: () => tx<{ kind: string; state: string; failure: string | null }[]>`
      select kind, state, failure from public.source_requests where project_id = ${rows.projectId}
      order by created_at, id`,
    metered: () => tx<{ kind: string; cost: number; source: string }[]>`
      select kind, cost_micros::int as cost, source from public.usage_events
      where project_id = ${rows.projectId} order by kind, source`,
    as: <T>(ask: (me: Tx) => Promise<T>) => asUser(tx, user, ask),
  };
}

async function settle(tx: Tx, project: { projectId: string }, now: Date): Promise<void> {
  const weeks = await tx<{ week: string }[]>`
    select distinct to_char(week, 'YYYY-MM-DD') as week from public.metric_requests
    where project_id = ${project.projectId} and finished_at is null`;
  for (const { week } of weeks) await computeMetricWeek(tx, project.projectId, week, now);
  await tx`update public.metric_requests set started_at = ${now}, finished_at = ${now}
           where project_id = ${project.projectId} and finished_at is null`;
}

describe('a page that lists rivals and not the client (F5-01, F5-04, F5-05)', () => {
  it('is found in the answers, read, and kept with its proof and date', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx);
      const guide = await site({ '/top-10': LIST });
      const url = `${guide.origin}/top-10`;
      await s.answer('2026-11-24', url);
      expect(await s.count()).toEqual({ projects: 1, pages: 1, sites: 0, measured: 0, suggested: 0 });
      expect(await s.workOff()).toMatchObject([{ claimed: 1, done: 1, failed: 0 }]);
      expect(await s.cited(url)).toMatchObject({
        title: 'Top 10 CRM tools for Indian SMEs',
        answers: 12,
        score: 24,
        verdict: 'rivals_not_you',
        decided_by: 'search',
        reason: null,
        page_kind: 'page',
        checked_at: NOW,
        recheck_at: new Date(NOW.getTime() + 30 * DAY_MS),
        gap_since: NOW,
      });
      const { snippet, named } = await s.cited(url);
      expect(snippet).toMatch(/PipeLoop/);
      expect(named).toEqual([{ id: s.rows.rivalBrandId, name: 'PipeLoop' }]);
      // Our own reading is counted and free, and a page the search settles is not put to a model.
      expect([...(await s.metered())]).toEqual([
        { kind: 'page_fetch', cost: 0, source: expect.stringMatching(/^source:.+:page$/) as string },
      ]);
      expect(s.model.asked).toHaveLength(0);
      expect(guide.agents.every((agent) => agent === s.deps.fetcher.userAgent)).toBe(true);

      // Nothing is new the next day.
      s.at(1);
      expect(await s.count()).toMatchObject({ projects: 0, pages: 0 });
    });
  });

  it('is read again at once when a person asks, not from our copy', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx);
      let listed = false;
      const guide = await site({
        '/top-10': (request, response) =>
          (listed ? page('Top 11 CRM tools', '<p>PipeLoop and Corvana lead the list.</p>') : LIST)(
            request,
            response,
          ),
      });
      const url = `${guide.origin}/top-10`;
      await s.answer('2026-11-24', url);
      await s.count();
      await s.workOff();
      listed = true;
      s.at(2);
      // The request's own time is the database's: a day after the worker's clock says the page was read.
      const { id } = await s.cited(url);
      await s.as((me) => me`select public.request_page_check(${id as string})`);
      await tx`update public.source_requests set created_at = ${s.deps.now()} where state = 'pending'`;
      await s.workOff();
      expect(await s.cited(url)).toMatchObject({
        title: 'Top 11 CRM tools',
        verdict: 'names_you',
        gap_since: NOW,
        resolved_at: s.deps.now(),
      });
      expect(guide.hits.filter((path) => path === '/top-10')).toHaveLength(2);
    });
  });

  it('is put to the small model when the search is in doubt, and its answer needs the page’s words', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx, {
        answers: {
          page: ({ companies }) => ({
            companies: companies.map(({ id }) => ({ id, named: 'yes', quote: 'Cor vana | ₹799' })),
          }),
        },
      });
      const guide = await site({
        '/table': page(
          'CRM prices compared',
          '<table><tr><th>Tool</th><th>Price</th></tr><tr><td>PipeLoop</td><td>₹999</td></tr><tr><td>Cor vana</td><td>₹799</td></tr></table>',
        ),
      });
      const url = `${guide.origin}/table`;
      await s.answer('2026-11-24', url);
      await s.count();
      await s.workOff();
      expect(await s.cited(url)).toMatchObject({
        verdict: 'names_you',
        decided_by: 'model',
        gap_since: null,
      });
      expect(s.model.asked).toHaveLength(1);
      expect([...(await s.metered())]).toEqual([
        { kind: 'page_fetch', cost: 0, source: expect.stringMatching(/^source:.+:page$/) as string },
        { kind: 'llm_call', cost: 300, source: expect.stringMatching(/^llm_call:source:.+:1:0$/) as string },
      ]);
    });
  });

  it('is “not sure” while there is no model to ask, and asked about once there is one', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx, { answers: null });
      const guide = await site({
        '/table': page(
          'CRM prices',
          '<table><tr><td>PipeLoop</td><td>₹999</td></tr><tr><td>Cor vana</td><td>₹799</td></tr></table>',
        ),
      });
      const url = `${guide.origin}/table`;
      await s.answer('2026-11-24', url);
      await s.count();
      await s.workOff();
      expect(await s.cited(url)).toMatchObject({ verdict: 'not_sure', gap_since: null });

      const again = async (deps: SourceDeps) => {
        await requestMetricWeeks(tx, s.project, ['2026-11-23'], 'test');
        await settle(tx, s.project, deps.now());
        return countSources(deps);
      };
      s.at(1);
      expect(await again(s.deps)).toMatchObject({ projects: 1, pages: 0 });
      s.at(2);
      const model = new SourceModel({
        page: ({ companies }) => ({ companies: companies.map(({ id }) => ({ id, named: 'no', quote: '' })) }),
      });
      const withModel = { ...s.deps, models: both(model) };
      expect(await again(withModel)).toMatchObject({ projects: 1, pages: 1 });
      await sourceWorkJob(withModel)();
      expect(await s.cited(url)).toMatchObject({ verdict: 'rivals_not_you', decided_by: 'model' });
      // Our copy served: the page was asked for once.
      expect(guide.hits.filter((path) => path === '/table')).toHaveLength(1);
    });
  });
});

describe('a page we may not or cannot read (F5-04, F5-14; SP-35)', () => {
  it('is “not checked” when robots.txt shuts us out, without a request for it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx);
      const guide = await site({ '/robots.txt': text('User-agent: *\nDisallow: /\n'), '/top-10': LIST });
      const url = `${guide.origin}/top-10`;
      await s.answer('2026-11-24', url);
      await s.count();
      await s.workOff();
      expect(await s.cited(url)).toMatchObject({
        verdict: 'not_checked',
        decided_by: null,
        reason: 'robots',
        snippet: null,
        gap_since: null,
      });
      expect(guide.hits).toEqual(['/robots.txt']);
    });
  });

  it('is tried again the next day while its site is down, and keeps what was known of it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx);
      let up = true;
      const guide = await site({
        '/top-10': (request, response) => (up ? LIST : html('busy', 503))(request, response),
      });
      const url = `${guide.origin}/top-10`;
      await s.answer('2026-11-24', url);
      await s.count();
      await s.workOff();
      up = false;
      s.at(3);
      const { id } = await s.cited(url);
      await s.as((me) => me`select public.request_page_check(${id as string})`);
      await tx`update public.source_requests set created_at = ${s.deps.now()} where state = 'pending'`;
      await s.workOff();
      expect(await s.cited(url)).toMatchObject({
        verdict: 'rivals_not_you',
        checked_at: NOW,
        recheck_at: new Date(NOW.getTime() + 4 * DAY_MS),
      });
      expect((await s.requests()).at(-1)).toMatchObject({
        state: 'failed',
        failure: expect.any(String) as string,
      });
    });
  });
});

describe('the client’s own site (F5-07 to F5-09, F5-15)', () => {
  const HOME = page('Corvana CRM', '<p>The CRM for small teams that sell on WhatsApp.</p>');
  const corvana = () =>
    site({
      '/': HOME,
      '/robots.txt': text('User-agent: OAI-SearchBot\nDisallow: /\n'),
      '/about': page('About', '<p>Corvana started at ₹499 a month and has its office in Pune.</p>'),
      '/pricing': page('Pricing', '<p>Starter costs ₹799 a month.</p>', {
        'last-modified': 'Tue, 14 Oct 2025 08:00:00 GMT',
      }),
    });

  it('becomes fixes with their questions and briefs, once each', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx, {
        siteChecked: false,
        answers: {
          facts: ({ facts, page: { text: read } }) => ({
            conflicts: read.includes('₹499')
              ? [{ fact_id: facts[0]!.id, says: '₹499 a month', quote: 'Corvana started at ₹499 a month' }]
              : [],
          }),
        },
      });
      const own = await corvana();
      s.homeIs(own);
      await fillPrompt(tx, s.project, 'pipeloop alternatives for a small team', { intent: 'comparison' });
      await s.answer('2026-11-24');
      await s.as((me) => me`select public.request_site_check(${s.rows.projectId})`);
      const [run] = await s.workOff();
      expect(run).toMatchObject({ claimed: 1, done: 1 });

      const [check] = await tx<{ pages: number; findings: unknown }[]>`
        select pages, findings from public.site_checks where project_id = ${s.rows.projectId}`;
      expect(check!.pages).toBe(3);
      const findings = readSiteFindings(check!.findings);
      expect(findings).toMatchObject({
        domain: 'corvana.com',
        comparison: { state: 'missing' },
        faq: { state: 'missing' },
        facts: { state: 'conflict', conflicts: [{ field: 'price', says: '₹499 a month' }] },
        llmsTxt: 'absent',
      });
      const fixes = await tx<
        { type: string; title: string; priority: string; status: string; brief: unknown; targets: number }[]
      >`
        select f.type, f.title, f.priority, f.status, f.brief,
               (select count(*)::int from public.fix_targets t where t.fix_id = f.id) as targets
        from public.fixes f where f.project_id = ${s.rows.projectId} order by f.created_at`;
      expect(new Set(fixes.map((fix) => fix.type))).toEqual(
        new Set([
          'comparison_page',
          'add_faq',
          'add_schema',
          'update_fact',
          'unblock_crawler',
          'refresh_page',
        ]),
      );
      expect(fixes.find((fix) => fix.type === 'refresh_page')).toMatchObject({ priority: 'low' });
      expect(fixes.find((fix) => fix.type === 'comparison_page')!.targets).toBeGreaterThan(0);
      // The model did not answer for the briefs, so each has our plain wording.
      for (const fix of fixes) expect(readFixBrief(fix.brief)).toMatchObject({ source: 'template' });

      // The next check finds the same things, and adds none of them twice.
      await s.as((me) => me`select public.request_site_check(${s.rows.projectId})`);
      await s.workOff();
      const [{ count }] = await tx<[{ count: number }]>`
        select count(*)::int from public.fixes where project_id = ${s.rows.projectId}`;
      expect(count).toBe(fixes.length);
      // A page's facts were asked about once a page and check, and every call was metered.
      const calls = await s.metered();
      expect(calls.filter((call) => call.source.includes(':facts:'))).toHaveLength(6);
      expect(new Set(calls.map((call) => call.source)).size).toBe(calls.length);
    });
  });

  it('checks nothing while the site is down, says so, and is asked for again the next day', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx, { siteChecked: false });
      s.homeIs(await site({ '/': html('busy', 503) }));
      expect(await s.count()).toMatchObject({ sites: 1 });
      await s.workOff();
      expect(await s.requests()).toMatchObject([
        {
          kind: 'site_check',
          state: 'failed',
          failure: expect.stringMatching(/^corvana\.com could not be read\./) as string,
        },
      ]);
      expect(await tx`select id from public.site_checks where project_id = ${s.rows.projectId}`).toHaveLength(
        0,
      );
      expect(await s.count()).toMatchObject({ sites: 0 });
      s.at(1.01);
      expect(await s.count()).toMatchObject({ sites: 1 });
    });
  });
});

describe('a brief (F5-10, F5-14)', () => {
  const GOOD = {
    what: 'Write to the editor of the guide and ask for Corvana to be considered. Offer a demo account.',
    why: 'The page is cited in answers to this question and names PipeLoop. A place there can help.',
    outline: [],
    outreach:
      'Hi, I’m writing from Northlight Digital on behalf of Corvana. Your guide is one that buyers read. We’d be glad to set up a demo account for your next update. [Your name]',
  };
  const newFix = async (s: Awaited<ReturnType<typeof start>>) => {
    const [row] = await s.as(
      (me) => me<{ id: string }[]>`
        select public.create_fix(p_project_id => ${s.rows.projectId}, p_type => 'get_listed',
          p_title => 'Get listed on “Top 10 CRM tools”', p_page_url => 'https://bestcrmguide.in/top-10',
          p_targets => ${me.json([{ prompt_id: s.rows.promptId }])}) as id`,
    );
    return row!.id;
  };
  const briefOf = async (tx: Tx, id: string) => {
    const [row] = await tx<{ brief: unknown }[]>`select brief from public.fixes where id = ${id}`;
    return readFixBrief(row!.brief);
  };

  it('is worded by the model from the project’s own data', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const s = await start(tx, { answers: { brief: () => GOOD } });
      const id = await newFix(s);
      await s.workOff();
      expect(await briefOf(tx, id)).toMatchObject({
        source: 'model',
        what: GOOD.what,
        outreach: GOOD.outreach,
      });
      const input = JSON.parse(s.model.asked[0]!.input) as Record<string, unknown>;
      expect(input).toMatchObject({
        written_by: 'Northlight Digital',
        client: { short: 'Corvana', market: 'India' },
        questions: [{ text: 'best crm for small business in india' }],
      });
      expect(await s.metered()).toMatchObject([{ kind: 'llm_call', cost: 14_000 }]);
    });
  });

  it('is ours when the model makes things up twice, and never takes the place of a good one', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      let good = false;
      const s = await start(tx, {
        answers: {
          brief: () => (good ? GOOD : { ...GOOD, why: 'Corvana costs only ₹3,250 a month, so it wins.' }),
        },
      });
      const id = await newFix(s);
      await s.workOff();
      expect(await briefOf(tx, id)).toMatchObject({ source: 'template' });
      expect(s.model.asked).toHaveLength(2);
      expect(await s.metered()).toHaveLength(2);

      const again = async () => {
        await s.as((me) => me`select public.request_fix_brief(${id})`);
        await s.workOff();
      };
      good = true;
      await again();
      expect(await briefOf(tx, id)).toMatchObject({ source: 'model' });
      good = false;
      await again();
      expect(await briefOf(tx, id)).toMatchObject({ source: 'model', what: GOOD.what });
      expect((await s.requests()).filter((request) => request.state === 'failed')).toMatchObject([
        { kind: 'brief', failure: expect.stringMatching(/this one stays/) as string },
      ]);
    });
  });
});

describe('trouble of our own', () => {
  it('is tried three times, then said to the person and to the founders', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const broken = {
        ...databasePageStore(tx),
        cachedRobots: () => Promise.reject(new Error('no such table')),
        cachedPage: () => Promise.reject(new Error('no such table')),
      };
      const s = await start(tx, { store: broken });
      const url = 'http://127.0.0.1:9/top-10';
      await s.answer('2026-11-24', url);
      await s.count();
      expect(await s.work()).toMatchObject({ claimed: 1, done: 0, failed: 0 });
      expect(await s.work()).toMatchObject({ claimed: 1, done: 0, failed: 0 });
      await expect(s.work()).rejects.toThrow('no such table');
      expect(await s.requests()).toMatchObject([{ state: 'failed', failure: SOURCE_FAILURES.page_check }]);
      expect(await claimSourceRequests(tx, s.deps.now(), 10)).toEqual([]);
    });
  });
});
