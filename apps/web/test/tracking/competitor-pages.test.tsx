import { WINNER_RULE, storedMetricValue, type MetricRow } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// By path, not as a dependency: the web app's build must not wait for the seed tools' and the worker's.
import { SPEC_CLIENTS } from '../../../../tools/seed/src/spec';
import { specWeeks } from '../../../../tools/seed/src/spec-weeks';
import type { PromptRow, RivalChangeRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import type * as ProjectsModule from '../../lib/workspaces/projects';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { WEEK, rate, row } from './rows';
import { table } from './table';

/*
 * The Competitors page and a rival's own page, rendered as the server renders them, from the rows the
 * metrics job stores for step 11's acceptance fixture (section 5; `pnpm seed:spec`). F4-01 to F4-06,
 * F4-09, F4-12, F4-13.
 */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ requireProject: vi.fn(), fetchPromptVersions: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', async (original) => ({
  ...(await original<typeof ProjectsModule>()),
  ...projects,
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  useRouter: () => ({ push: vi.fn() }),
}));

const { default: Competitors } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/competitors/page');
const { default: Rival } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/competitors/[brandId]/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const OTHER = '7a2b3c4d-0000-4000-8000-000000000003';
const BASE = `/w/${W}/projects/${P}`;
const LAST = '2026-11-23';

const specOf = (project: string) => specWeeks(SPEC_CLIENTS.find((client) => client.project === project)!);
const data = specOf('Corvana CRM');
const idFor = (name: string) => data.brands.find((brand) => brand.name === name)!.id;
const [CORVANA, PIPELOOP, SALESMINT] = ['Corvana', 'PipeLoop', 'Salesmint'].map(idFor) as [
  string,
  string,
  string,
];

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

/** The fixture's prompts; as in its rows, a prompt's id is its text. */
const branded = new Set(data.checks.filter((check) => check.branded).map((check) => check.prompt));
const versions: PromptRow[] = data.project.prompts.map((prompt) => ({
  id: prompt.text,
  workspace_id: W,
  project_id: P,
  text: prompt.text,
  intent: prompt.intent,
  language: prompt.language,
  country: 'IN',
  schedule: 'weekly',
  priority_rank: null,
  status: 'active',
  is_branded: branded.has(prompt.text),
  version: 1,
  supersedes_id: null,
  superseded_at: null,
  created_at: '2026-11-01T00:00:00Z',
}));

const stored = (rows: readonly MetricRow[], project = P) =>
  rows.map((each, index) => ({
    id: index + 1,
    computed_at: '2026-12-02T00:00:00Z',
    ...storedMetricValue({ workspace_id: W, project_id: project }, each),
  }));
const brandRows = (of = data, project = P) =>
  of.brands.map(({ id, name, role }) => ({ id, name, role, project_id: project, parent_brand_id: null }));
const change = (id: number, name: string, what: 'added' | 'removed', changed_at: string): RivalChangeRow => ({
  id,
  workspace_id: W,
  project_id: P,
  name,
  change: what,
  changed_at,
});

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
    name: 'Corvana CRM',
    market: 'IN',
    language: 'en',
    status: 'active',
    domain: 'corvana.com',
    activePrompts: versions.length,
  });
  projects.fetchPromptVersions.mockResolvedValue(versions);
  db.on('brands', 'select', table(brandRows()));
  db.on(
    'rival_domains',
    'select',
    table(data.brands.flatMap(({ id, domains }) => domains.map((domain) => ({ brand_id: id, domain })))),
  );
  db.on('metric_values', 'select', table(stored(data.rows)));
});

const page = async (query: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await Competitors({
      params: Promise.resolve({ workspaceId: W, projectId: P }),
      searchParams: Promise.resolve(query),
    }),
  );
const rivalPage = async (brandId: string, query: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await Rival({
      params: Promise.resolve({ workspaceId: W, projectId: P, brandId }),
      searchParams: Promise.resolve(query),
    }),
  );

/** Text as the page shows it, without tags. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

/** The matrix as its rows: the prompt's cell and each engine's, as text, with the cell's address. */
function matrixOf(html: string): { prompt: string; cells: { text: string; href: string | null }[] }[] {
  const body = html.slice(html.indexOf('tbl mx')).split('<tbody>')[1]!.split('</tbody>')[0]!;
  return body
    .split('<tr>')
    .slice(1)
    .map((tr) => {
      const [prompt, ...cells] = tr.split('<td>').slice(1);
      return {
        prompt: text(prompt!).trim(),
        cells: cells.map((cell) => ({
          text: text(cell).trim(),
          href: /href="([^"]+)"/.exec(cell)?.[1]?.replaceAll('&amp;', '&') ?? null,
        })),
      };
    });
}
const rowFor = (html: string, prompt: string) =>
  matrixOf(html)
    .find((each) => each.prompt.startsWith(prompt))!
    .cells.map((cell) => cell.text);

describe('the Competitors page, on step 11 section 5’s fixture', () => {
  it('counts the client’s labels over 25 × 4 = 100 cells, each with its share', async () => {
    const shown = text(await page());
    expect(shown).toContain('Latest check · 25 non-branded prompts × 4 engines = 100 cells.');
    expect(shown).toContain('Missing 42 Another brand wins; Corvana is named in no run 42% of 100 cells');
    expect(shown).toContain('Weak 34 Another brand wins; Corvana is named in 1 to 3 runs 34% of 100 cells');
    expect(shown).toContain('Strong 13 Corvana wins 13% of 100 cells');
    expect(shown).toContain('Open 11 Nobody wins: the cheapest questions to win 11% of 100 cells');
    // What the counts rest on (DR-02), and the note section 4.2 asks for beside Weak.
    expect(shown).toContain('294 valid answers of 300, coverage 100%: 3 runs for each cell.');
    expect(shown).toContain(
      'Weak cells are where engines already name Corvana but rank another brand higher: the closest to win.',
    );
    expect(shown).toContain('1 of the open cells shows no AI Overview, so nobody can win it yet.');
  });

  it('puts each rival’s gaps, head-to-head and source types in one line, linked to its page', async () => {
    const html = await page();
    const shown = text(html);
    expect(shown).toContain(
      'PipeLoop pipeloop.com 23 cells across 14 prompts Gap rate 23% PipeLoop ahead in 17 of 24 Corvana in 7 Review sites 46%, own site 28%, YouTube 11%',
    );
    expect(shown).toContain(
      'Briskly brisklycrm.com 15 cells across 9 prompts Gap rate 15% Briskly ahead in 12 of 21 Corvana in 9 Listicles 39%, Reddit 22%, own site 20%',
    );
    expect(shown).toContain(
      'Salesmint salesmint.in 9 cells across 6 prompts Gap rate 9% Corvana ahead in 11 of 18 Salesmint in 7 Own site 41%, news 19%',
    );
    for (const name of ['PipeLoop', 'Briskly', 'Salesmint'])
      expect(html).toContain(`href="${BASE}/competitors/${idFor(name)}"`);
  });

  it('shows who wins each question on each engine, with the runs that name the client', async () => {
    const html = await page();
    const winners = (prompt: string) => rowFor(html, prompt).map((cell) => cell.replace(/^\w+: /, ''));
    expect(winners('best CRM for small business in India')).toEqual([
      'PipeLoop Corvana 2 of 3',
      'Briskly Corvana 0 of 3',
      'PipeLoop Corvana 3 of 3',
      'PipeLoop Corvana 1 of 3',
    ]);
    const named = (prompt: string) => winners(prompt).map((cell) => cell.replace(/ Corvana \d of \d$/, ''));
    expect(named('CRM with WhatsApp integration')).toEqual([
      'Briskly',
      'Nobody',
      'No AI Overview',
      'Briskly',
    ]);
    expect(named('CRM under ₹1,000 a month')).toEqual(['Salesmint', 'Nobody', 'Corvana', 'Salesmint']);
    // The label is there for a screen reader too, not only as a colour.
    expect(rowFor(html, 'best CRM for small business in India').map((cell) => cell.split(':')[0])).toEqual([
      'weak',
      'missing',
      'weak',
      'weak',
    ]);
    // Each engine's model labels and answers head its column (DR-02, SP-36).
    const head = text(html.slice(html.indexOf('tbl mx')).split('</thead>')[0]!);
    expect(head).toContain('ChatGPT gpt-6 74 of 75 answers');
    expect(head).toContain('AI Overviews No model label disclosed 72 of 75 answers');
  });

  it('marks branded prompts and counts them nowhere (F4-04)', async () => {
    const html = await page();
    const rows = matrixOf(html);
    expect(rows).toHaveLength(28);
    const marked = rows.filter((each) => each.prompt.endsWith('Branded · not counted'));
    expect(marked).toHaveLength(3);
    expect(rowFor(html, 'Corvana vs PipeLoop').map((cell) => cell.split(' ')[0])).toEqual([
      'Corvana',
      'Corvana',
      'Corvana',
      'PipeLoop',
    ]);
    // Counted, they would make it 28 prompts and 112 cells.
    expect(text(html)).not.toContain('112 cells');
    // Nor is their intent offered as a filter: no counted cell has it.
    expect(html).not.toContain('Brand prompts');
    expect(html).toContain('Price prompts');
  });

  it('opens the three answers of every cell (F4-13)', async () => {
    const cells = matrixOf(await page()).flatMap((each) => each.cells);
    expect(cells).toHaveLength(112);
    const engines = ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'];
    const [first] = data.project.prompts;
    const check = encodeURIComponent(`${WEEK}|${first!.text}`).replaceAll('%20', '+');
    expect(cells.slice(0, 4).map((cell) => cell.href)).toEqual(
      engines.map((engine) => `${BASE}/answers?engine=${engine}&check=${check}`),
    );
    // Even one with no AI Overview: its card says what Google showed instead.
    expect(cells.every((cell) => cell.href !== null)).toBe(true);
    expect(new Set(cells.map((cell) => cell.href)).size).toBe(112);
  });

  it('states the winner rule in one sentence (F4-13)', async () => {
    const shown = text(await page());
    expect(WINNER_RULE).toBe(
      'The winner is the brand named in at least 2 of the 3 runs with the best average position; a tie goes to the higher share of voice, first in the cell and then over the week, and stays shared if they are level on both.',
    );
    expect(shown).toContain(WINNER_RULE);
    expect(shown).toContain('A brand named in 1 of 3 runs is “sometimes”, not a win.');
  });

  it('filters by engine, intent, label and week, each count following', async () => {
    const onGemini = await page({ engine: 'gemini' });
    expect(text(onGemini)).toContain('25 non-branded prompts on Gemini = 25 cells');
    expect(matrixOf(onGemini).every((each) => each.cells.length === 1)).toBe(true);
    // The choices hold on the way to a rival's page.
    expect(onGemini).toContain(`href="${BASE}/competitors/${PIPELOOP}?engine=gemini"`);

    const price = await page({ intent: 'price' });
    const asked = data.project.prompts.filter((prompt) => prompt.intent === 'price');
    expect(asked).toHaveLength(6);
    expect(text(price)).toContain('5 non-branded price prompts × 4 engines = 20 cells');
    expect(matrixOf(price).map((each) => each.prompt)).toEqual(
      asked.map(({ text: words }) => (branded.has(words) ? `${words} Branded · not counted` : words)),
    );

    const open = await page({ label: 'open' });
    const rows = matrixOf(open);
    // The eleven open cells, in the questions that have one; the page's counts stay the whole week's.
    const opens = rows.flatMap((each) => each.cells).filter((cell) => cell.text.startsWith('open: '));
    expect(opens).toHaveLength(11);
    expect(opens.filter((cell) => cell.text === 'open: No AI Overview')).toHaveLength(1);
    expect(rows.every((each) => each.cells.some((cell) => cell.text.startsWith('open: ')))).toBe(true);
    expect(rows.every((each) => !each.prompt.includes('Branded'))).toBe(true);
    expect(text(open)).toContain('Missing 42');
    expect(text(open)).toContain('Show all cells');

    const before = text(await page({ week: LAST }));
    expect(before).toContain('Week of 23 Nov 2026 · 25 non-branded prompts × 4 engines = 100 cells');
    expect(before).not.toContain('Missing 42');
  });

  it('dates each change to the rival list (F4-09, section 4.6)', async () => {
    db.on(
      'rival_changes',
      'select',
      table([
        change(1, 'Salesmint', 'added', '2026-11-25T10:30:00+00:00'),
        change(2, 'Zentrail', 'removed', '2026-12-02T10:30:00+00:00'),
      ]),
    );
    expect(text(await page())).toContain(
      'Rival list changes: 2 Dec 2026, Zentrail removed; 25 Nov 2026, Salesmint added as a rival. Every week is recomputed from the stored answers with today’s list.',
    );
  });

  it('says a rival just added has its numbers on the way, rather than showing zeros (SP-35)', async () => {
    const added = 'ffffffff-0000-4000-8000-000000000001';
    db.on(
      'brands',
      'select',
      table([
        ...brandRows(),
        { id: added, name: 'Zentrail', role: 'rival', project_id: P, parent_brand_id: null },
      ]),
    );
    expect(text(await page())).toContain(
      'Zentrail No website yet, so its citations read as others’ Just added: its gaps and head-to-head follow in a few minutes, from the answers already stored.',
    );
    const own = text(await rivalPage(added));
    expect(own).toContain(
      'Zentrail was just added as a rival. Its numbers follow in a few minutes, from the answers already stored.',
    );
    expect(own).not.toMatch(/\b0 (cells|prompts)|0%|share of voice/);
  });

  it('still shows who wins with no rival tracked', async () => {
    db.on('brands', 'select', table(brandRows().filter((brand) => brand.role === 'client')));
    const html = await page();
    expect(text(html)).toContain('No rivals yet The matrix below names every brand that wins a question');
    // The button above the page, and the one in the empty card, both open Project setup's Rivals card.
    expect(html.match(new RegExp(`href="${BASE}/setup#rivals"`, 'g'))).toHaveLength(2);
    expect(rowFor(html, 'best CRM for small business in India')).toHaveLength(4);
  });

  it('says what comes next before the first check', async () => {
    db.on('metric_values', 'select', table([]));
    const shown = text(await page());
    expect(shown).toContain('No data yet Competitor gaps appear after the first check, at');
    expect(shown).not.toMatch(/\b0 cells|0%/);
  });

  it('counts nothing when every prompt names the client, and still shows the matrix', async () => {
    projects.fetchPromptVersions.mockResolvedValue(versions.filter((version) => version.is_branded));
    db.on(
      'metric_values',
      'select',
      table(stored(data.rows.filter((each) => each.metric !== 'cell' || each.branded))),
    );
    const html = await page();
    expect(text(html)).toContain(
      'Every prompt names the client, so the headline numbers have nothing to measure.',
    );
    expect(text(html)).not.toContain('Missing 0');
    expect(matrixOf(html)).toHaveLength(3);
    const own = text(await rivalPage(PIPELOOP));
    expect(own).toContain('Every prompt names the client');
    expect(own).not.toMatch(/\b0 (cells|prompts)/);
  });

  it('says when the filters leave nothing to count', async () => {
    for (const html of [await page({ intent: 'brand' }), await rivalPage(PIPELOOP, { intent: 'brand' })]) {
      expect(text(html)).toContain('No non-branded prompt was checked here in this week');
      expect(text(html)).not.toMatch(/\b0 (cells|prompts|non-branded)|Gap rate/);
    }
  });
});

describe('a rival’s own page (F4-05), on the same fixture', () => {
  it('shows PipeLoop’s gaps by engine and intent, its record and every source behind its wins', async () => {
    const html = await rivalPage(PIPELOOP);
    const shown = text(html);
    expect(shown).toContain(
      'PipeLoop pipeloop.com · share of voice 27.9% (runs 26.0% to 29.6%) against Corvana’s 14.2% (runs 13.1% to 15.0%)',
    );
    expect(shown).toContain('They win, you’re absent 23 cells across 14 prompts · 23% of cells');
    expect(shown).toContain(
      'Head-to-head 17 of 24 cells where PipeLoop ranks higher, both named in 2+ runs. Corvana ranks higher in 7.',
    );
    expect(shown).toContain('294 valid answers of 300, coverage 100%: 3 runs for each cell.');
    // The gaps by engine and by intent each add up to the 23.
    const bars = [...html.matchAll(/class="nm">([^<]+)<.*?class="val">(\d+)</g)].map(
      ([, name, count]) => [name, Number(count)] as const,
    );
    expect(bars.map(([name]) => name)).toEqual([
      'ChatGPT',
      'Gemini',
      'AI Overviews',
      'AI Mode',
      'Discovery',
      'Comparison',
      'Problem',
      'Price',
    ]);
    const sum = (part: typeof bars) => part.reduce((total, [, count]) => total + count, 0);
    expect(sum(bars.slice(0, 4))).toBe(23);
    expect(sum(bars.slice(4))).toBe(23);
    expect(shown).toContain('ChatGPT 5 gpt-6 · 74 of 75 answers');
    expect(shown).toContain('Source types behind their wins Review sites 46%, own site 28%, YouTube 11%,');
    expect(shown).toContain('210 citations in the 38 cells it wins');
  });

  it('lists the gap prompts, each opening its cell’s three answers', async () => {
    const html = await rivalPage(PIPELOOP);
    const links = [...html.matchAll(/href="([^"]*\/answers\?[^"]*)"/g)].map((match) => match[1]);
    expect(links).toHaveLength(23);
    expect(new Set(links).size).toBe(23);
    expect(text(html)).toContain('PipeLoop is named in at least 2 runs and Corvana in none.');
  });

  it('lists the cells of any other label, whose counts add up to every cell (F4-03)', async () => {
    const html = await rivalPage(SALESMINT, { label: 'they_rank_higher' });
    const counts = [...text(html).matchAll(/(?:absent|higher|level|named|win|wins) · (\d+)/g)].map((match) =>
      Number(match[1]),
    );
    expect(counts.reduce((total, count) => total + count, 0)).toBe(100);
    expect(text(html)).toContain(
      '11 of them name Corvana in only 1 run, so the head-to-head leaves them out.',
    );
    expect(html.match(/\/answers\?/g)).toHaveLength(18);
    // One run of three is "sometimes", never a win (section 7).
    const sometimes = text(await rivalPage(SALESMINT, { label: 'sometimes' }));
    expect(sometimes).toContain('Salesmint is named in 1 of 3 runs: “sometimes”, never a win.');
    expect(sometimes).toContain('1 of 3 runs · sometimes');
    expect(sometimes).not.toContain('1 of 3 runs · wins');
  });

  it('draws the gap rate by week, with the day the rival joined the list (F4-09)', async () => {
    db.on(
      'rival_changes',
      'select',
      table([
        change(1, 'Salesmint', 'added', '2026-11-25T10:30:00+00:00'),
        change(2, 'Zentrail', 'added', '2026-12-02T10:30:00+00:00'),
      ]),
    );
    const shown = text(await rivalPage(SALESMINT));
    expect(shown).toContain('Gap rate by week');
    expect(shown).toContain('A 25 Nov 2026 Salesmint added as a rival');
    expect(shown).toContain('9 of 100 cells');
    // Another rival's change is not its history.
    expect(shown).not.toContain('Zentrail');
  });

  it('follows the engine: its own gaps, share of voice and trend', async () => {
    const shown = text(await rivalPage(PIPELOOP, { engine: 'chatgpt' }));
    expect(shown).toContain('They win, you’re absent 5 cells across 5 prompts · 20% of cells');
    expect(shown).toContain('25 non-branded prompts on ChatGPT = 25 cells');
    expect(shown).toContain('The same cells on ChatGPT, by what the buyer is asking.');
    // Share of voice and the weekly rate are kept for all intents, and say so under an intent (S11-19).
    const price = text(await rivalPage(PIPELOOP, { engine: 'chatgpt', intent: 'price' }));
    expect(price).toMatch(/against Corvana’s [\d.]+% \(runs [^)]+\) on ChatGPT, all intents /);
    expect(price).toContain('non-branded prompts on ChatGPT, all intents. Every week is recomputed');
  });

  it('is not found for the client, or for a brand that is not this project’s rival', async () => {
    await expect(rivalPage(CORVANA)).rejects.toThrow('not-found');
    await expect(rivalPage('0c0c0c0c-0000-4000-8000-000000000099')).rejects.toThrow('not-found');
  });
});

describe('two competing clients of one agency (section 4.6)', () => {
  it('keeps each project’s brands, cells and changes out of the other’s pages', async () => {
    const competitor = specOf('Quillmark Legal');
    db.on('brands', 'select', table([...brandRows(), ...brandRows(competitor, OTHER)]));
    db.on('metric_values', 'select', table([...stored(data.rows), ...stored(competitor.rows, OTHER)]));
    db.on(
      'rival_changes',
      'select',
      table([{ ...change(9, 'Lexora Law', 'added', '2026-12-01T00:00:00+00:00'), project_id: OTHER }]),
    );
    const shown = text(await page());
    expect(shown).toContain('25 non-branded prompts × 4 engines = 100 cells');
    for (const { name } of competitor.brands) expect(shown).not.toContain(name);
    await expect(rivalPage(competitor.brands[1]!.id)).rejects.toThrow('not-found');
    // Every read names the project, and the websites those of its own rivals alone.
    for (const name of ['metric_values', 'brands', 'rival_changes'])
      for (const query of db.queriesOn(name)) expect(query.filters).toContainEqual(['eq', 'project_id', P]);
    const rivals = data.brands.filter((brand) => brand.role === 'rival').map((brand) => brand.id);
    for (const query of db.queriesOn('rival_domains')) {
      const [, , asked] = query.filters.find(([method]) => method === 'in')!;
      expect(rivals).toEqual(expect.arrayContaining(asked as string[]));
    }
  });
});

describe('a cell without enough to go on', () => {
  it('shows why in the matrix and says how many have no label', async () => {
    const [first] = versions;
    const cells = data.rows.filter((each) => each.metric === 'cell' && each.week === WEEK);
    const thin = cells.map((each) =>
      each.prompt_id === first!.id && each.engine === 'gemini'
        ? {
            ...each,
            result: { ...each.result, value: null, state: 'not_enough_runs' as const },
            detail: { runs: 1 },
          }
        : each,
    );
    db.on(
      'metric_values',
      'select',
      table(stored([...thin, row('mention_rate', rate(1, 3), { brand_id: CORVANA })])),
    );
    const html = await page();
    expect(rowFor(html, first!.text)[1]).toBe('Not enough runs');
    expect(text(html)).toContain('1 cell has no label (1 with fewer than 2 valid runs).');
    expect(text(html)).toContain('of 99 cells');
  });
});
