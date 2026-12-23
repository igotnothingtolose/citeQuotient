import { numberValue, storedMetricValue, type MetricRow } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckRow, PromptRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { BRISKLY, CORVANA, PIPELOOP, WEEK, corvanaTiles, rate, row } from './rows';
import { table } from './table';

/*
 * The overview and the answers behind its numbers, rendered as the server renders them, from the
 * metric layer's stored rows (step 08 sections 4.4 and 5; F2-11 to F2-14, F2-17; SP-35).
 */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ requireProject: vi.fn(), fetchPromptVersions: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', () => projects);
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  useRouter: () => ({ push: vi.fn() }),
}));

const { default: Overview } = await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/page');
const { default: Answers } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/answers/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const DAILY = '9a000000-0000-4000-8000-000000000001';
const LINK = 'a1000000-0000-4000-8000-000000000001';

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

function prompt(index: number, extra: Partial<PromptRow> = {}): PromptRow {
  return {
    id: `9b000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    workspace_id: W,
    project_id: P,
    text: `Prompt ${index}`,
    intent: 'discovery',
    language: 'en',
    country: 'IN',
    schedule: 'weekly',
    priority_rank: null,
    status: 'active',
    is_branded: false,
    version: 1,
    supersedes_id: null,
    superseded_at: null,
    created_at: '2026-11-01T00:00:00Z',
    ...extra,
  };
}

const PROMPTS = [
  ...Array.from({ length: 24 }, (_, index) => prompt(index + 1)),
  prompt(25, { id: DAILY, text: 'best CRM for small business in India', schedule: 'daily' }),
  prompt(26, { text: 'Corvana vs PipeLoop', intent: 'comparison', is_branded: true }),
];

function check(id: string, version: string, scheduled: string, extra: Partial<CheckRow> = {}): CheckRow {
  return {
    id,
    workspace_id: W,
    project_id: P,
    prompt_version_id: version,
    scheduled_for: scheduled,
    posted_at: scheduled,
    closed_at: scheduled,
    status: 'complete',
    runs_expected: 12,
    runs_returned: 12,
    is_branded: false,
    created_at: scheduled,
    ...extra,
  };
}

const stored = (rows: readonly MetricRow[]) =>
  rows.map((each, index) => ({
    id: index + 1,
    computed_at: '2026-12-02T00:00:00Z',
    ...storedMetricValue({ workspace_id: W, project_id: P }, each),
  }));

let db: FakeDb;
beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  access.requireWorkspace.mockResolvedValue({
    user: { id: 'u1', email: 'priya@northlight.example', name: 'Priya Shah' },
    workspace: summary,
    workspaces: [summary],
  });
  projects.requireProject.mockResolvedValue({
    id: P,
    name: 'Corvana',
    market: 'IN',
    language: 'en',
    status: 'active',
    domain: 'corvana.com',
    activePrompts: 26,
  });
  projects.fetchPromptVersions.mockResolvedValue(PROMPTS);
  db.on('brands', 'select', {
    data: [
      { id: CORVANA, name: 'Corvana', role: 'client' },
      { id: BRISKLY, name: 'Briskly', role: 'rival' },
      { id: PIPELOOP, name: 'PipeLoop', role: 'rival' },
    ],
    error: null,
  });
});

const params = (query: Record<string, string> = {}) => ({
  params: Promise.resolve({ workspaceId: W, projectId: P }),
  searchParams: Promise.resolve(query),
});

/** Text as the page shows it, without tags. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('the overview (step 08 section 5)', () => {
  it('shows the tiles, the brand table, the branded panel and the sensitivity, each number with its basis', async () => {
    db.on(
      'metric_values',
      'select',
      table(
        stored([
          ...corvanaTiles(),
          row('share_of_voice', rate(220, 789), { brand_id: PIPELOOP }),
          row('share_of_voice', rate(162, 789), { brand_id: BRISKLY }),
          row('sentiment_positive', rate(141, 220), { brand_id: PIPELOOP }),
          row('sentiment_neutral', rate(70, 220), { brand_id: PIPELOOP }),
          row('sentiment_negative', rate(9, 220), { brand_id: PIPELOOP }),
          row('phrases', numberValue({ value: 1 }), {
            brand_id: PIPELOOP,
            detail: { phrases: [{ text: 'simple pipeline', count: 41 }] },
          }),
          row('mention_rate', rate(34, 35, { n_valid: 35, n_requested: 36 }), { branded: true }),
          row('sentiment_positive', rate(24, 34), { branded: true }),
          row('prompt_count', numberValue({ value: 3 }), { branded: true, brand_id: null }),
          row('citation_share', rate(124, 1310)),
        ]),
      ),
    );
    db.on('checks', 'select', table([check('c1', PROMPTS[0]!.id, `${WEEK}T09:00:00.000Z`)]));
    const html = renderToStaticMarkup(await Overview(params()));
    const page = text(html);
    expect(page).toContain(
      'Mention rate 38.1% Runs: 35.7% to 39.8% 294 valid answers of 300 Last week 30.8% +7.3 points Within normal swing',
    );
    expect(page).toContain(
      'Citation rate 25.6% Runs: 23.0% to 27.6% 262 answers that show sources Last week 12.9% +12.7 points Real change',
    );
    expect(page).toContain('PipeLoop 27.9%');
    expect(page).toContain('“simple pipeline” (41)');
    expect(page).toContain('Named in 97.1% 34 of 35 valid answers · 3 prompts');
    expect(page).toContain('Positive mentions 71% 24 of 34 mentions');
    expect(page).toContain('124 of 1,310 citations go to Corvana’s pages');
    expect(page).toContain('Sensitivity: about 11.4 points.');
    // Stored in UTC, shown in the viewer's zone (F2-20).
    expect(page).toContain(
      'Weeks run Monday to Sunday and dates are in UTC; times are shown in your time zone.',
    );
    // A metric no row holds is "Not checked", never a zero (SP-35).
    expect(page).toContain('Cited but not named Not checked');
    // Every number links to its answers (F2-17), and the CSV is metrics only.
    expect(html).toContain(`href="/w/${W}/projects/${P}/answers?week=${WEEK}"`);
    // The cited-but-not-named rate opens the answers it flags (step 09).
    expect(html).toContain(`href="/w/${W}/projects/${P}/answers?week=${WEEK}&amp;flag=cited_not_named"`);
    expect(html).toContain(`/answers?week=${WEEK}&amp;brand=${PIPELOOP}&amp;phrase=simple+pipeline`);
    expect(html).toContain(`href="/api/workspaces/${W}/projects/${P}/metrics?week=${WEEK}"`);
    // Every read is the member's own session, of this project only.
    for (const query of db.queriesOn('metric_values'))
      expect(query.filters).toContainEqual(['eq', 'project_id', P]);
  });

  it('says what comes next before the first check, rather than showing zeros', async () => {
    db.on('metric_values', 'select', { data: [], error: null });
    const page = text(renderToStaticMarkup(await Overview(params())));
    expect(page).toContain('Waiting for the first check');
    expect(page).toContain('25 prompts × 4 engines × 3 runs = 300 answers');
    expect(page).not.toMatch(/0\.0%/);
  });

  it('suggests discovery prompts when every prompt names the client (F2-20)', async () => {
    projects.fetchPromptVersions.mockResolvedValue(PROMPTS.map((row) => ({ ...row, is_branded: true })));
    db.on('metric_values', 'select', { data: [], error: null });
    const page = text(renderToStaticMarkup(await Overview(params())));
    expect(page).toContain(
      'Every prompt names the client, so the headline numbers have nothing to measure. Add discovery prompts',
    );
    expect(page).not.toContain('0 prompts × 4 engines');
  });

  it('notes a partial check and reads one prompt’s own numbers under the prompt filter', async () => {
    const promptRow = (metric: MetricRow['metric'], named: number) =>
      row(metric, rate(named, 3, { runs: 3, n_valid: 3, n_requested: 3 }), {
        grain: 'prompt',
        prompt_id: DAILY,
        check_id: 'c9',
        checked_on: '2026-12-01',
      });
    db.on(
      'metric_values',
      'select',
      table(stored([...corvanaTiles(), promptRow('mention_rate', 2), promptRow('citation_rate', 1)])),
    );
    db.on(
      'checks',
      'select',
      table([
        check('c9', DAILY, `2026-12-01T02:00:00.000Z`, {
          status: 'partial',
          runs_expected: 4,
          runs_returned: 3,
        }),
      ]),
    );
    const page = text(renderToStaticMarkup(await Overview(params({ prompt: DAILY }))));
    expect(page).toContain('One prompt: “best CRM for small business in India”.');
    expect(page).toContain('1 check this week closed partial after 24 hours. 3 of 4 runs');
    expect(page).toContain('Mention rate 66.7%');
    expect(page).toContain('No comparison for this filter');
  });
});

describe('the answers behind a number (F2-17)', () => {
  it('lists the checks the number read, as plain text, never as markup', async () => {
    db.on('metric_values', 'select', table(stored(corvanaTiles())));
    db.on(
      'checks',
      'select',
      table([
        check('w1', PROMPTS[0]!.id, `${WEEK}T09:00:00.000Z`),
        check('b1', PROMPTS[25]!.id, `${WEEK}T09:00:00.000Z`, { is_branded: true }),
        ...['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'].map((day, index) =>
          check(`d${index}`, DAILY, `${day}T02:00:00.000Z`),
        ),
      ]),
    );
    db.onRpc('answers_behind', {
      data: [
        {
          link_id: LINK,
          check_id: 'w1',
          prompt_version_id: PROMPTS[0]!.id,
          engine: 'gemini',
          run_index: 2,
          answer_id: 'a1',
          answered_at: '2026-11-30T09:05:00Z',
          status: 'ok',
          model_label: 'gemini-3-pro',
          captured_at: '2026-11-30T09:04:00Z',
          markdown: 'Try **PipeLoop** <img src=x onerror="alert(1)">',
          extraction_status: 'complete',
          brands: [
            {
              position: 1,
              brand_id: PIPELOOP,
              name: 'PipeLoop',
              role: 'rival',
              phrases: ['simple pipeline'],
            },
          ],
          citations: [],
          no_sources: true,
          cited_not_named: false,
          named_not_cited: false,
          total: 1,
        },
      ],
      error: null,
    });
    const html = renderToStaticMarkup(await Answers(params({ week: WEEK, engine: 'gemini' })));
    expect(db.rpcCalls).toEqual([
      {
        name: 'answers_behind',
        args: {
          p_project_id: P,
          p_check_ids: ['w1', 'd1', 'd2', 'd3'],
          p_engine: 'gemini',
          p_brand_id: null,
          p_phrase: null,
          p_limit: 25,
          p_offset: 0,
          p_run: null,
          p_flag: null,
          p_link_ids: null,
        },
      },
    ]);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=');
    const page = text(html);
    expect(page).toContain('Answers on Gemini');
    expect(page).toContain('Gemini · run 2 of 3 · gemini-3-pro');
    expect(page).toContain('Brands named, in order: 1. PipeLoop');
    // Each answer opens its evidence card (step 09), and shows its flags.
    expect(html).toContain(`href="/w/${W}/projects/${P}/answers/${LINK}"`);
    expect(page).toContain('No sources');
    // The same answers, as the processed CSV (step 09 section 4.7), with the list's own filters.
    expect(html).toContain(
      `<a href="/api/workspaces/${W}/projects/${P}/answers?week=${WEEK}&amp;engine=gemini" class="btn" download="">`,
    );
  });

  it('lists one run or one flag, saying so in the title (step 09 section 4.5)', async () => {
    db.on('metric_values', 'select', table(stored(corvanaTiles())));
    db.on('checks', 'select', table([check('w1', PROMPTS[0]!.id, `${WEEK}T09:00:00.000Z`)]));
    db.onRpc('answers_behind', { data: [], error: null });
    const html = renderToStaticMarkup(
      await Answers(params({ week: WEEK, flag: 'cited_not_named', run: '2', engine: 'chatgpt' })),
    );
    expect(db.rpcCalls[0]?.args).toMatchObject({ p_run: 2, p_flag: 'cited_not_named', p_engine: 'chatgpt' });
    const page = text(html);
    expect(page).toContain('Answers flagged “Cited but not named” from run 2 on ChatGPT');
    expect(page).toContain('No answer here is flagged “Cited but not named” once extracted.');
    // Nothing to download from an empty list.
    expect(page).not.toContain('Download CSV');
    // An address with anything else is read without that filter.
    await Answers(params({ week: WEEK, flag: 'everything', run: '4' }));
    expect(db.rpcCalls[1]?.args).toMatchObject({ p_run: null, p_flag: null });
  });

  it('lists the answers that cite a site or a page over the 30 days they were counted in (F5-01)', async () => {
    const page = 'c0000000-0000-4000-8000-000000000001';
    const other = 'a1000000-0000-4000-8000-000000000002';
    db.on(
      'source_snapshots',
      'select',
      table([{ project_id: P, window_from: '2026-11-06', window_to: '2026-12-06' }]),
    );
    db.on(
      'source_pages',
      'select',
      table([
        {
          id: page,
          project_id: P,
          url: 'https://www.saasreviewhub.com/pipeloop-alternatives/',
          title: 'PipeLoop alternatives | SaaSReviewHub',
          site: 'saasreviewhub.com',
          class: 'third_party',
          link_ids: [LINK],
        },
      ]),
    );
    db.on(
      'cited_sites',
      'select',
      table([
        { project_id: P, site: 'saasreviewhub.com', link_ids: [LINK, other] },
        { project_id: P, site: 'profile:Corvana Pune', link_ids: [LINK] },
      ]),
    );
    db.on(
      'checks',
      'select',
      table([
        check('w0', PROMPTS[0]!.id, '2026-11-02T09:00:00.000Z'),
        check('w1', PROMPTS[0]!.id, '2026-11-23T09:00:00.000Z'),
        check('w2', PROMPTS[1]!.id, '2026-11-30T09:00:00.000Z'),
        check('b1', PROMPTS[25]!.id, '2026-11-30T09:00:00.000Z', { is_branded: true }),
      ]),
    );
    db.onRpc('answers_behind', { data: [], error: null });

    // A question, a week or an intent in the address says nothing here: the count had none.
    const html = renderToStaticMarkup(
      await Answers(params({ source: page, week: WEEK, intent: 'price', prompt: DAILY, engine: 'gemini' })),
    );
    expect(db.rpcCalls[0]?.args).toMatchObject({
      p_check_ids: ['w1', 'w2'],
      p_link_ids: [LINK],
      p_engine: 'gemini',
    });
    expect(text(html)).toContain('Answers citing “PipeLoop alternatives” on Gemini');
    expect(text(html)).toContain('Corvana · 6 Nov to 5 Dec 2026 · 0 answers · newest first');
    expect(text(html)).toContain(
      'No answer of these 30 days cites “PipeLoop alternatives” within these filters.',
    );
    expect(html).toContain(`<a class="btn" href="/w/${W}/projects/${P}/sources">`);

    const site = renderToStaticMarkup(await Answers(params({ site: 'saasreviewhub.com' })));
    expect(db.rpcCalls[1]?.args).toMatchObject({ p_link_ids: [LINK, other], p_engine: null });
    expect(text(site)).toContain('Answers citing saasreviewhub.com');
    expect(site).toContain(`<a class="btn" href="/w/${W}/projects/${P}/sources?tab=sites">`);
    const profile = renderToStaticMarkup(await Answers(params({ site: 'profile:Corvana Pune' })));
    expect(text(profile)).toContain('Answers citing the business profile “Corvana Pune”');

    // A page of another project's, or one no answer cites any more, has no answers to ask for.
    const gone = renderToStaticMarkup(
      await Answers(params({ source: 'c0000000-0000-4000-8000-000000000009' })),
    );
    expect(text(gone)).toContain('No answer of these 30 days cites this page.');
    expect(db.rpcCalls).toHaveLength(3);
  });

  it('says a source’s answers are not counted yet before the project’s first count (SP-35)', async () => {
    db.on('source_snapshots', 'select', { data: [], error: null });
    const html = renderToStaticMarkup(await Answers(params({ site: 'saasreviewhub.com' })));
    expect(text(html)).toContain('Not checked yet');
    expect(db.rpcCalls).toEqual([]);
  });

  it('reads the branded panel’s checks for its links, and one check’s window for a daily cell', async () => {
    db.on('metric_values', 'select', table(stored(corvanaTiles())));
    db.on(
      'checks',
      'select',
      table([
        check('w1', PROMPTS[0]!.id, `${WEEK}T09:00:00.000Z`),
        check('b1', PROMPTS[25]!.id, `${WEEK}T09:00:00.000Z`, { is_branded: true }),
        ...['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'].map((day, index) =>
          check(`9c000000-0000-4000-8000-00000000000${index}`, DAILY, `${day}T02:00:00.000Z`),
        ),
      ]),
    );
    db.onRpc('answers_behind', { data: [], error: null });
    await Answers(params({ week: WEEK, branded: '1' }));
    await Answers(params({ check: '9c000000-0000-4000-8000-000000000002', engine: 'chatgpt' }));
    expect(db.rpcCalls.map((call) => call.args.p_check_ids)).toEqual([
      ['b1'],
      [
        '9c000000-0000-4000-8000-000000000000',
        '9c000000-0000-4000-8000-000000000001',
        '9c000000-0000-4000-8000-000000000002',
      ],
    ]);
  });
});
