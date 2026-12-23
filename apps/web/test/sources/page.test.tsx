import { storedMetricValue } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FixRow, SourcePageRow, SourceRequestRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import type * as ProjectsModule from '../../lib/workspaces/projects';
import { rate, row } from '../tracking/rows';
import { table } from '../tracking/table';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { usageRow } from '../workspaces/plan-rows';
import {
  ALTERNATIVES,
  BASE,
  BRISKLY,
  CORVANA,
  FINDINGS,
  LISTICLE,
  NOW,
  OWN_PAGES,
  P,
  PAGES,
  PIPELOOP,
  REDDIT,
  SITES,
  W,
  fix,
  fixId,
  pageId,
  prompt,
  request,
  siteCheck,
  snapshot,
  sourcePage,
} from './rows';

/*
 * The Sources screen, rendered as the server renders it, from what the worker stores for step 12's
 * acceptance fixture (section 5): F5-01 to F5-08, F5-13, F5-14; SP-35.
 */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ requireProject: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', async (original) => ({
  ...(await original<typeof ProjectsModule>()),
  ...projects,
}));
vi.mock('../../app/(app)/actions', () => ({ sourcePageAction: vi.fn(), siteCheckAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const { default: Sources } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/sources/page');

const summary: WorkspaceSummary = {
  id: W,
  type: 'agency',
  name: 'Northlight Digital',
  status: 'active',
  billingCountry: 'IN',
  planId: 'growth',
  deletionScheduledFor: null,
  createdAt: '2026-12-01T00:00:00Z',
  role: 'member',
};

let db: FakeDb;
const pages = (...rows: SourcePageRow[]) => db.on('source_pages', 'select', table([...rows, ...OWN_PAGES]));
const fixes = (...rows: FixRow[]) => db.on('fixes', 'select', table(rows));
const requests = (...rows: SourceRequestRow[]) => db.on('source_requests', 'select', table(rows));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW });
  db = fakeDb();
  db.onRpc('plan_usage', { data: [usageRow('growth', '2026-12-01T00:00:00Z')], error: null });
  server.createClient.mockResolvedValue(db.client);
  access.requireWorkspace.mockResolvedValue({
    user: { id: 'u1', email: 'priya@northlight.example', name: 'Priya Shah' },
    workspace: summary,
    workspaces: [summary],
  });
  projects.requireProject.mockResolvedValue({
    id: P,
    name: 'Corvana CRM',
    market: 'IN',
    language: 'en',
    status: 'active',
    domain: 'corvana.com',
    activePrompts: 14,
    nonBrandedPrompts: 12,
  });
  const brand = { workspace_id: W, project_id: P, parent_brand_id: null, created_at: '2026-11-01T00:00:00Z' };
  db.on(
    'brands',
    'select',
    table([
      { ...brand, id: CORVANA, name: 'Corvana CRM', role: 'client' },
      { ...brand, id: PIPELOOP, name: 'PipeLoop', role: 'rival' },
      { ...brand, id: BRISKLY, name: 'Briskly', role: 'rival' },
    ]),
  );
  db.on(
    'brand_aliases',
    'select',
    table([
      {
        id: 'al1',
        workspace_id: W,
        project_id: P,
        brand_id: CORVANA,
        alias: 'Corvana',
        match_case: false,
        context_words: null,
        created_at: '2026-11-01T00:00:00Z',
      },
    ]),
  );
  db.on('prompts', 'select', table(Array.from({ length: 12 }, (_, index) => prompt(index + 1))));
  db.on('source_snapshots', 'select', table([snapshot()]));
  db.on('cited_sites', 'select', table(SITES));
  db.on('site_checks', 'select', table([siteCheck()]));
  pages(...PAGES);
  fixes();
  requests();
});

const params = (query: Record<string, string> = {}) => ({
  params: Promise.resolve({ workspaceId: W, projectId: P }),
  searchParams: Promise.resolve(query),
});
const render = async (query?: Record<string, string>) => renderToStaticMarkup(await Sources(params(query)));
const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/ ([.,:;?])/g, '$1');
/** One card of the gap list. */
const card = (html: string, title: string) => {
  const start = html.indexOf(`<article class="card" aria-label="${title}">`);
  expect(start, title).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf('</article>', start));
};

describe('pages that list rivals, not you (F5-04 to F5-06, F5-13)', () => {
  it('ranks section 5’s gaps by score, each with its counts, rivals, proof and date', async () => {
    const html = await render();
    const page = text(html);
    expect(page).toContain(
      'Pages AI cites for Corvana CRM’s questions over the last 30 days, who they help, and what to fix on corvana.com.',
    );
    const order = [...html.matchAll(/<article class="card" aria-label="([^"]*)"/g)].map((match) => match[1]);
    expect(order).toEqual([
      'Top 10 CRM tools for Indian SMEs',
      'PipeLoop alternatives',
      'Salesmint review: pros and cons',
      'Which CRM do you use for a small sales team? : r/smallbusiness',
      'CRM pricing compared',
    ]);
    const listicle = text(card(html, order[0]!));
    expect(listicle).toContain('Cited in 9 answers, 6 prompts, 3 engines');
    expect(listicle).toContain('Rivals named PipeLoop, Briskly, Salesmint, Ledgerly');
    expect(listicle).toContain('Names Corvana? No · checked 1 Dec 2026');
    expect(listicle).toContain('Proof: “1. PipeLoop 2. Briskly 3. Salesmint 4. Ledgerly”');
    expect(listicle).toContain('Suggested: Pitch for inclusion');
    // A place that seems to be paid for says so, in the page's own words (F5-14).
    expect(listicle).toContain(
      'Likely paid placement: the page says “Featured listings are paid placements”. Whether to pay for a place is your decision.',
    );
    const alternatives = text(card(html, order[1]!));
    expect(alternatives).toContain('Cited in 6 answers, 4 prompts, 2 engines');
    expect(alternatives).toContain('Suggested: Request a listing and offer a demo account');
    const thread = text(card(html, order[3]!));
    expect(thread).toContain('community');
    expect(thread).toContain('Cited in 5 answers, 3 prompts, 2 engines');
    expect(thread).toContain('Rivals named PipeLoop, Briskly');
    expect(thread).toContain(
      'Suggested: Not editable; a disclosed founder reply where the community allows it',
    );
    // Every count opens its answers (F2-17), and the page itself opens apart from the app.
    expect(card(html, order[0]!)).toContain(`href="${BASE}/answers?source=${LISTICLE.id}"`);
    expect(card(html, order[0]!)).toContain(
      '<a href="https://bestcrmguide.in/top-crm-india" target="_blank" rel="noopener noreferrer nofollow" class="url muted">bestcrmguide.in/top-crm-india</a>',
    );
  });

  it('shows coverage as the share of checked pages, what nobody could read beside it (F5-13)', async () => {
    const page = text(await render());
    expect(page).toContain('Coverage of cited pages 22.9% 11 of 48 checked pages name Corvana');
    expect(page).toContain('Without an answer 2 1 could not be read, 1 not sure; neither counts in coverage');
    expect(page).toContain(
      'Counted from 576 valid answers of 580 to non-branded prompts, 6 Nov to 5 Dec 2026. ChatGPT (gpt-6), Gemini (gemini-3-pro) and AI Overviews (no model label disclosed).',
    );
  });

  it('says “Not checked” and why instead of guessing, and makes no fix of it unread (SP-35)', async () => {
    const html = await render();
    const blocked = card(html, 'Salesmint review: pros and cons');
    expect(text(blocked)).toContain('Names Corvana? Not checked · tried 1 Dec 2026');
    expect(text(blocked)).toContain('Rivals named Not checked');
    expect(text(blocked)).toContain('Why: The page blocked our fetcher and the JavaScript fallback.');
    expect(text(blocked)).toContain('Suggested: Check by hand, and mark it if it names Corvana');
    expect(text(blocked)).not.toContain('Proof');
    expect(blocked).toMatch(/<button[^>]*disabled=""[^>]*value="fix"|value="fix"[^>]*disabled=""/);
    const doubtful = card(html, 'CRM pricing compared');
    expect(text(doubtful)).toContain('Names Corvana? Not sure · checked 1 Dec 2026');
    expect(text(doubtful)).toContain('Why: The page compares brands in a table that may include Corvana.');
    expect(doubtful).toContain('value="fix"');
    expect(doubtful).not.toContain('disabled');
  });

  it('shows the fix a page has instead of making another, and what was asked of the worker', async () => {
    fixes(
      fix(1, { source_page_id: LISTICLE.id, status: 'in_progress', brief_at: '2026-12-02T09:00:00Z' }),
      fix(2, {
        source_page_id: REDDIT.id,
        status: 'won',
        brief_at: '2026-10-02T09:00:00Z',
        won_at: '2026-11-13T09:00:00Z',
      }),
      // Its brief is still being written.
      fix(3, { source_page_id: ALTERNATIVES.id }),
    );
    requests(
      request({ id: 'r1', page_id: LISTICLE.id }),
      request({
        id: 'r2',
        page_id: REDDIT.id,
        state: 'failed',
        finished_at: '2026-12-05T09:00:00Z',
        failure: 'The site did not answer in time. We try again.',
      }),
      // The schedule's own: it comes round again by itself, so nobody is told.
      request({
        id: 'r3',
        page_id: pageId(2),
        state: 'failed',
        requested_by: null,
        fresh: false,
        finished_at: '2026-12-05T09:00:00Z',
        failure: 'The site failed to answer. We try again.',
      }),
    );
    const html = await render();
    const listicle = card(html, 'Top 10 CRM tools for Indian SMEs');
    expect(listicle).toContain(`href="${BASE}/fixes?fix=${fixId(1)}"`);
    expect(text(listicle)).toContain('Fix: In progress');
    expect(text(listicle)).toContain('Suggested: Pitch for inclusion; brief ready');
    expect(listicle).not.toContain('value="fix"');
    expect(text(listicle)).toContain('Checking again…');
    // Won once, and in the list again: another fix can be made, beside the one won.
    const thread = card(html, 'Which CRM do you use for a small sales team? : r/smallbusiness');
    expect(text(thread)).toContain('Fix: Won');
    expect(thread).toContain('value="fix"');
    expect(text(thread)).toContain(
      'Checked again without an answer: The site did not answer in time. We try again.',
    );
    expect(text(thread)).not.toContain('brief ready');
    const alternatives = card(html, 'PipeLoop alternatives');
    expect(text(alternatives)).toContain('Fix: To do');
    expect(text(alternatives)).toMatch(/Suggested: Request a listing and offer a demo account(?!;)/);
    expect(text(alternatives)).not.toContain('We try again');
  });

  it('lists the 20 strongest of 60 gaps and keeps the rest in the archive (F5-06, F5-14)', async () => {
    pages(...Array.from({ length: 60 }, (_, index) => sourcePage(index + 1, { score: index + 1 })));
    const html = await render();
    const titles = (from: string) =>
      [...from.matchAll(/<article class="card" aria-label="([^"]*)"/g)].map((match) => match[1]);
    expect(titles(html)).toEqual(Array.from({ length: 20 }, (_, index) => `Page ${60 - index}`));
    expect(text(html)).toContain('Pages that name rivals, not Corvana 60 The strongest 20 are listed');
    expect(html).toContain(`href="${BASE}/sources?archive=1"`);
    expect(text(html)).toContain('40 more in the archive');
    const archive = await render({ archive: '1' });
    expect(titles(archive)).toEqual(Array.from({ length: 40 }, (_, index) => `Page ${40 - index}`));
  });

  it('lists what closed: found naming the client, or marked by a person, who can take it back', async () => {
    pages(
      ...PAGES,
      sourcePage(21, {
        title: 'Top 5 sales tools',
        site: 'salestools.in',
        verdict: 'names_you',
        snippet: null,
        // No answer cites it any more: it stays a page that was won.
        answers: 0,
        prompt_ids: [],
        resolved_at: '2026-10-14T09:00:00Z',
      }),
      sourcePage(22, {
        title: 'CRM round-up',
        site: 'roundup.in',
        verdict: 'names_you',
        decided_by: 'person',
        snippet: null,
        resolved_at: '2026-12-04T09:00:00Z',
        names_us_at: '2026-12-04T09:00:00Z',
        names_us_by: 'u1',
      }),
    );
    fixes(fix(1, { source_page_id: pageId(21), status: 'won', won_at: '2026-11-13T09:00:00Z' }));
    const html = await render();
    const closed = html.slice(html.indexOf('Resolved'));
    expect(text(closed)).toMatch(/CRM round-up · roundup\.in.*Top 5 sales tools · salestools\.in/);
    expect(text(closed)).toContain('Marked as naming Corvana on 4 Dec 2026');
    expect(text(closed)).toContain('Names Corvana since 14 Oct 2026 · fix confirmed as won on 13 Nov 2026');
    expect([...closed.matchAll(/value="undo"/g)]).toHaveLength(1);
    // Pages that never were a gap are not news.
    expect(text(closed)).not.toContain('Page 100');
  });

  it('says how many pages on Missing sites are still to be read', async () => {
    const unread = { verdict: null, decided_by: null, checked_at: null, snippet: null, named: [] };
    pages(
      sourcePage(31, { ...unread, site: 'saasreviewhub.com' }),
      sourcePage(32, { ...unread, site: 'reddit.com', class: 'community' }),
      // Shared: its pages are not read. And nobody cites the last one any more.
      sourcePage(33, { ...unread, site: 'crmratings.in' }),
      sourcePage(34, { ...unread, site: 'reddit.com', class: 'community', answers: 0 }),
    );
    const page = text(await render());
    expect(page).toContain(
      '2 more pages on sites that never name Corvana are still to be read, the most cited first.',
    );
    expect(page).toContain('Coverage of cited pages Not checked No cited page has been read yet');
    expect(page).toContain('No gaps found The pages answers cite are still being read.');
  });

  it('waits for the first count without a zero (SP-35)', async () => {
    db.on('source_snapshots', 'select', { data: [], error: null });
    for (const tab of ['gaps', 'sites', 'own']) {
      const page = text(await render({ tab }));
      expect(page).toContain('No data yet The pages answers cite appear after the first check, at');
      expect(page).not.toMatch(/\b0\b/);
    }
  });
});

describe('cited sites by who they help (F5-01, F5-02)', () => {
  it('labels section 5’s sites and leaves one cited twice unlabelled', async () => {
    const html = await render({ tab: 'sites' });
    const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].slice(1).map((match) => text(match[1]!).trim());
    expect(rows.slice(0, 5)).toEqual([
      'saasreviewhub.com 58 4 2 0% 0 of 58 Missing',
      'reddit.com 47 4 2 0% 0 of 47 Missing',
      'crmratings.in 36 4 2 47% 17 of 36 Shared',
      'startupstack.in 21 4 2 100% 21 of 21 Unique',
      'techledger.news 2 4 2 50% 1 of 2 Unlabelled',
    ]);
    // Neither the client's own site nor a rival's helps somebody else.
    expect(html).not.toContain('>corvana.com</a>');
    expect(html).not.toContain('pipeloop.com');
    expect(html).toContain(`href="${BASE}/answers?site=saasreviewhub.com"`);
    expect(html).toContain(`href="${BASE}/sources?tab=sites&amp;site=saasreviewhub.com"`);
  });

  it('shows the business profiles that may be a tracked brand’s, and what to do about one (F3-12)', async () => {
    const page = text(await render({ tab: 'sites' }));
    expect(page).toContain('corvana services pune Corvana CRM or PipeLoop 4');
    expect(page).not.toContain('sharma traders');
  });

  it('opens the pages of one site, with what reading each found', async () => {
    pages(
      ...PAGES,
      sourcePage(41, {
        site: 'saasreviewhub.com',
        title: 'CRM pricing',
        answers: 12,
        verdict: null,
        checked_at: null,
      }),
    );
    const html = await render({ tab: 'sites', site: 'saasreviewhub.com' });
    const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].slice(1).map((match) => text(match[1]!).trim());
    expect(rows).toEqual([
      'CRM pricing site41.in/page 12 1 1 Not checked',
      'PipeLoop alternatives saasreviewhub.com/pipeloop-alternatives 6 4 2 Names rivals, not Corvana 1 Dec 2026',
    ]);
    expect(text(html)).toContain(
      'Pages cited on saasreviewhub.com Cited in 58 answers, 4 prompts, 2 engines.',
    );
    expect(text(await render({ tab: 'sites', site: 'nobody.example' }))).toContain(
      'No answer of these 30 days cites this site.',
    );
  });
});

describe('your cited pages (F5-03)', () => {
  it('lists section 5’s pages with their engines and change, said in words (DR-02)', async () => {
    db.on(
      'metric_values',
      'select',
      table(
        [row('mention_rate', rate(112, 294)), row('citation_share', rate(88, 943))].map((each, index) => ({
          id: index + 1,
          computed_at: '2026-12-02T00:00:00Z',
          ...storedMetricValue({ workspace_id: W, project_id: P }, each),
        })),
      ),
    );
    const html = await render({ tab: 'own' });
    const rows = [...html.matchAll(/<tr>(.*?)<\/tr>/g)].slice(1).map((match) => text(match[1]!).trim());
    expect(rows).toEqual([
      'corvana.com/features/whatsapp 64 6 4 +22 within normal swing',
      'corvana.com/pricing 41 6 3 +9 within normal swing',
      'corvana.com/blog/crm-for-real-estate 6 6 1 −3 within normal swing',
    ]);
    const page = text(html);
    expect(page).toContain(
      'Citation share, latest check 9.3% 88 of 943 citations go to Corvana’s pages, week of 30 Nov 2026',
    );
    expect(page).toContain('Pages cited, last 30 days 3 on corvana.com');
    expect(page).toContain('These 30 days have 576 valid answers and the 30 before had 576');
    expect(html).toContain(`href="${BASE}/answers?source=${pageId(12)}"`);
  });

  it('says which days it counted once a client is not tracked any more (S12-43)', async () => {
    projects.requireProject.mockResolvedValue({
      id: P,
      name: 'Corvana CRM',
      market: 'IN',
      language: 'en',
      status: 'paused',
      domain: 'corvana.com',
      activePrompts: 14,
      nonBrandedPrompts: 12,
    });
    vi.setSystemTime(new Date('2027-02-20T10:00:00Z'));
    const own = text(await render({ tab: 'own' }));
    expect(own).toContain('Corvana CRM’s questions over the 30 days to 5 Dec 2026, who they help');
    expect(own).toContain('Pages cited, 30 days to 5 Dec 2026 3 on corvana.com');
    expect(own).not.toContain('last 30 days');
    expect(text(await render({ tab: 'check' }))).toContain(
      'Last run 1 Dec 2026; no next one while the client is not tracked.',
    );
    db.on('site_checks', 'select', table([]));
    expect(text(await render({ tab: 'check' }))).toContain(
      'It does not run while the client is not tracked.',
    );
  });

  it('promises no check to a client whose trial has ended (S07-04)', async () => {
    db.onRpc('plan_usage', {
      data: [usageRow('trial', '2026-11-20T00:00:00Z', { ended: true })],
      error: null,
    });
    expect(text(await render({ tab: 'check' }))).toContain(
      'Last run 1 Dec 2026; no next one while the client is not tracked.',
    );
    db.on('source_snapshots', 'select', table([]));
    expect(text(await render())).toContain(
      'No data yet The pages answers cite appear after the first check, once the client is tracked.',
    );
  });

  it('colours a change only when it is a real one (DR-02)', async () => {
    const [pricing, whatsapp, blog] = OWN_PAGES;
    db.on(
      'source_pages',
      'select',
      table([
        pricing!,
        { ...whatsapp!, change_verdict: 'real_change' as const },
        { ...blog!, change_verdict: 'too_early_to_tell' as const },
      ]),
    );
    const html = await render({ tab: 'own' });
    expect(html).toMatch(/style="color:var\(--acc-ink\)">\+22<\/span><div[^>]*>real change</);
    expect(html).toMatch(/<span class="num">\+9<\/span><div[^>]*>within normal swing</);
    expect(html).toMatch(/<span class="num">−3<\/span><div[^>]*>too early to tell</);
  });

  it('says so when no page of the client’s is cited, or nothing was counted', async () => {
    db.on('source_pages', 'select', table(PAGES));
    db.on('source_snapshots', 'select', table([snapshot({ previous_answers: 0 })]));
    const page = text(await render({ tab: 'own' }));
    expect(page).toContain('None of your pages is cited yet');
    expect(page).toContain('Citation share, latest check Not checked No week has been counted yet');
    expect(page).toContain('There are no answers from the 30 days before to compare with yet.');
  });
});

describe('the site check (F5-07, F5-08)', () => {
  it('reports the comparison page, FAQ, schema, facts, crawlers, freshness and llms.txt', async () => {
    fixes(
      fix(6, { finding: 'comparison', status: 'todo', created_by: null }),
      fix(7, { finding: 'refresh:/blog/crm-for-real-estate', priority: 'low', created_by: null }),
      fix(8, { finding: 'schema:FAQPage', created_by: null }),
    );
    const html = await render({ tab: 'check' });
    const page = text(html);
    expect(page).toContain(
      'Monthly check of 10 key pages on corvana.com. Last run 1 Dec 2026; next 1 Jan 2027.',
    );
    expect(page).toContain(
      'Comparison page Missing No page compares Corvana with Briskly or PipeLoop. Buyers ask engines to compare, and they cite pages that do. Open the fix',
    );
    expect(html).toContain(`href="${BASE}/fixes?fix=${fixId(6)}"`);
    expect(page).toContain(
      'FAQ Present corvana.com/pricing answers common questions, and no FAQPage markup says so yet.',
    );
    expect(page).toContain(
      'Facts against your facts sheet 1 contradiction corvana.com/about says ₹499 a month; your facts sheet says Starter ₹799 a month.',
    );
    expect(page).toContain('llms.txt Not found Noted for information only.');
    expect(page).toMatch(/Organization Present Home page/);
    expect(page).toMatch(/SoftwareApplication Present \/features/);
    expect(page).toMatch(/Product Not needed SoftwareApplication covers it/);
    expect(page).toMatch(/FAQPage Missing On none of the pages checked Open the fix/);
    expect(page).toMatch(/LocalBusiness Optional For places customers visit/);
    // 13 months old: a low-priority fix. No date: unknown, never old (F5-08, F5-14).
    expect(page).toMatch(/\/blog\/crm-for-real-estate 1 Nov 2025 Refresh this page/);
    expect(html).toContain(`href="${BASE}/fixes?fix=${fixId(7)}"`);
    expect(page).toMatch(/\/pricing 10 Nov 2026 Fresh/);
    expect(page).toMatch(/\/integrations Unknown No date/);
    const crawlers = [...html.matchAll(/<tr>(.*?)<\/tr>/g)]
      .map((match) => text(match[1]!).trim())
      .filter((line) => /OpenAI|ChatGPT|Google|Gemini|Perplexity|Claude/.test(line));
    expect(crawlers).toEqual([
      'OAI-SearchBot ChatGPT search answers Allowed',
      'GPTBot OpenAI model training Blocked Training only; no effect on ChatGPT search',
      'Googlebot Google Search, AI Overviews and AI Mode Partly blocked May not read /pricing',
      'Google-Extended Gemini training and grounding Allowed',
      'ChatGPT-User Information Pages opened for a user’s question Allowed',
      'PerplexityBot Information Perplexity search Allowed',
      'Perplexity-User Information Pages opened for a Perplexity user Allowed',
      'Claude-SearchBot Information Claude search Allowed',
      'Claude-User Information Pages opened for a Claude user Allowed',
    ]);
    expect(page).toContain('corvana.com/about Not checked. The site did not answer in time. We try again.');
    expect(page).toContain(
      'None of the usual addresses leads to a page we could take for its comparison page or contact page.',
    );
    expect(html).toContain('Check now');
  });

  it('runs on the 1st until it has, and says what became of “Check now”', async () => {
    db.on('site_checks', 'select', { data: [], error: null });
    // A project without a first count still has a site to check.
    db.on('source_snapshots', 'select', { data: [], error: null });
    const first = text(await render({ tab: 'check' }));
    expect(first).toContain(
      'Site check runs on the 1st The monthly check reads about 10 key pages on corvana.com',
    );
    expect(first).toContain('The next runs on 1 Jan 2027.');
    expect(first).toContain('Check now');
    requests(request({ kind: 'site_check', state: 'running' }));
    const running = text(await render({ tab: 'check' }));
    expect(running).toContain('Checking corvana.com now…');
    expect(running).not.toContain('Check now');
    requests(
      request({
        kind: 'site_check',
        state: 'failed',
        finished_at: '2026-12-05T09:30:00Z',
        failure: 'corvana.com could not be read. The site did not answer in time. We try again.',
      }),
    );
    expect(text(await render({ tab: 'check' }))).toContain(
      'The last check did not work. corvana.com could not be read.',
    );
  });

  it('says “Not checked” for whatever it could not see (SP-35)', async () => {
    db.on(
      'site_checks',
      'select',
      table([
        siteCheck({
          findings: {
            ...FINDINGS,
            pages: FINDINGS.pages.map((page) => ({ ...page, state: 'not_checked', reason: 'timeout' })),
            comparison: { state: 'not_checked', url: null },
            faq: { state: 'not_checked', url: null, markup: 'not_checked' },
            schema: FINDINGS.schema.map((entry) => ({ ...entry, state: 'not_checked', url: null })),
            facts: { state: 'not_checked', pages: 0, conflicts: [] },
            crawlers: FINDINGS.crawlers.map((entry) => ({
              ...entry,
              status: 'not_checked',
              blockedPaths: [],
            })),
            llmsTxt: 'not_checked',
          },
        }),
      ]),
    );
    const page = text(await render({ tab: 'check' }));
    expect(page).toContain(
      'Comparison page Not checked No page of corvana.com could be read, so nobody knows.',
    );
    expect(page).toContain('FAQ Not checked');
    expect(page).toContain('Facts against your facts sheet Not checked');
    expect(page).toContain('llms.txt Not checked');
    expect([...page.matchAll(/Not checked No page’s markup could be read/g)]).toHaveLength(5);
    expect(page).not.toContain('Missing');
  });

  it('names the one address it could not read, when it read the rest of the site', async () => {
    db.on(
      'site_checks',
      'select',
      table([
        siteCheck({
          findings: {
            ...FINDINGS,
            pages: FINDINGS.pages.map((page) =>
              page.role === 'comparison' ? { ...page, state: 'not_checked', reason: 'timeout' } : page,
            ),
            comparison: { state: 'not_checked', url: null },
          },
        }),
      ]),
    );
    const page = text(await render({ tab: 'check' }));
    expect(page).toContain(
      'Comparison page Not checked corvana.com/compare could not be read, so nobody knows.',
    );
    expect(page).not.toContain('No page of corvana.com could be read');
  });
});
