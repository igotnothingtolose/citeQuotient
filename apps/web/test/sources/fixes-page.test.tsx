import { storedMetricValue, type Engine, type MetricRow } from '@cq/core';
import type { FixBrief } from '@cq/source-gaps/stored';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FixRow, FixTargetRow, SourceRequestRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import type * as ProjectsModule from '../../lib/workspaces/projects';
import { rate, row } from '../tracking/rows';
import { table } from '../tracking/table';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import {
  ALTERNATIVES,
  BASE,
  CORVANA,
  FIXES,
  NOW,
  P,
  PAGES,
  PIPELOOP,
  REAL_RISE,
  REDDIT,
  TARGETS,
  W,
  fix,
  fixId,
  prompt,
  promptId,
  request,
  targetsOfFix,
} from './rows';

/*
 * The fix list, rendered as the server renders it, over step 12's acceptance fixture (section 5):
 * F5-09 to F5-12, F5-14; DR-02, SP-35.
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
vi.mock('../../app/(app)/actions', () => ({
  fixSaveAction: vi.fn(),
  fixOwnerAction: vi.fn(),
  fixStatusAction: vi.fn(),
  fixBriefAction: vi.fn(),
  sourcePageAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const { default: Fixes } = await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/fixes/page');
const { FixDialog } = await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/fixes/fix-form');
const { WonDialog } = await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/fixes/fix-status');

const PRIYA = 'aaaaaaaa-0000-4000-8000-000000000001';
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

const BRIEF: FixBrief = {
  version: 1,
  source: 'model',
  model: 'claude-sonnet-5-5',
  what: 'Ask the editor to add Corvana, and offer a demo account.',
  why: 'The page is cited in 6 answers and names Briskly and Salesmint.',
  outline: [],
  outreach: 'Hello,\nI write from Northlight Digital on behalf of Corvana CRM. [your name]',
  payment: null,
};

let db: FakeDb;
const fixes = (...rows: FixRow[]) => db.on('fixes', 'select', table(rows));
const targets = (...rows: FixTargetRow[]) => db.on('fix_targets', 'select', table(rows));
const requests = (...rows: SourceRequestRow[]) => db.on('source_requests', 'select', table(rows));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW });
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
  db.on(
    'prompts',
    'select',
    table([
      ...Array.from({ length: 12 }, (_, index) => prompt(index + 1)),
      prompt(13, { text: 'is Corvana any good', is_branded: true }),
      prompt(14, { text: 'cheapest CRM in India', status: 'paused' }),
    ]),
  );
  db.on('source_pages', 'select', table(PAGES));
  db.onRpc('workspace_people', { data: [{ user_id: PRIYA, name: 'Priya Shah' }], error: null });
  fixes(...FIXES);
  targets(...TARGETS);
  requests();
});

/** The latest week's cells: how many of the 3 runs of a question on an engine name Corvana. */
function cells(...counts: (readonly [index: number, engine: Engine, named: number])[]): void {
  const rows: MetricRow[] = counts.map(([index, engine, k]) =>
    row(
      'cell',
      {
        ...rate(3, 1),
        runs: 3,
        n_valid: 3,
        n_requested: 3,
        coverage: 1,
        model_labels: [{ engine, label: engine === 'chatgpt' ? 'gpt-6' : null }],
      },
      {
        grain: 'prompt',
        check_id: `c${index}`,
        checked_on: '2026-11-30',
        prompt_id: promptId(index),
        engine,
        brand_id: null,
        detail: {
          runs: 3,
          brands: [
            { key: CORVANA, brand_id: CORVANA, name: 'Corvana CRM', role: 'client', k, average_position: 2 },
          ],
        },
      },
    ),
  );
  db.on(
    'metric_values',
    'select',
    table(
      [row('mention_rate', rate(112, 294)), ...rows].map((each, index) => ({
        id: index + 1,
        computed_at: '2026-12-01T00:00:00Z',
        ...storedMetricValue({ workspace_id: W, project_id: P }, each),
      })),
    ),
  );
}

async function render(search: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await Fixes({
      params: Promise.resolve({ workspaceId: W, projectId: P }),
      searchParams: Promise.resolve(search),
    }),
  );
}
/** The text a reader sees, without the tags. */
const words = (html: string): string =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
/** A fix's row of the table. */
const rowOf = (html: string, title: string): string =>
  html
    .slice(html.indexOf('<tbody>'))
    .split('<tr>')
    .find((part) => part.includes(title)) ?? '';

describe('the table (F5-09)', () => {
  it('shows section 5’s fix list with its questions, owners, statuses and dates', async () => {
    const html = await render();
    expect(words(html)).toContain(
      '4 fixes for Corvana CRM · 2 open. Each fix targets the questions it should move; “Won” needs before-and-after evidence.',
    );
    const at = (title: string) => {
      const line = rowOf(html, title);
      const chosen = [...line.matchAll(/<option[^>]* selected=""[^>]*>([^<]+)</g)].map(([, text]) => text);
      return { chosen, text: words(line) };
    };
    const listed = at('Get listed on “PipeLoop alternatives”');
    expect(listed.chosen).toEqual(['Agency content lead', 'In progress']);
    expect(listed.text).toMatch(/Get listed on a page 4 .* 20 Dec Brief/);
    const compared = at('Publish a Corvana vs PipeLoop comparison page');
    expect(compared.chosen).toEqual(['Client marketing', 'To do']);
    expect(compared.text).toMatch(/Create a comparison page 4 .* 10 Jan 2027 Brief/);
    const schema = at('Add FAQ schema to the pricing page');
    expect(schema.chosen).toEqual(['Agency developer', 'Done']);
    expect(schema.text).toMatch(/Add schema 3 .* Measuring until 20 Dec 10 Nov Brief/);
    const fact = at('Correct the old ₹499 price on the About page');
    expect(fact.chosen).toEqual(['Client', 'Won']);
    expect(fact.text).toMatch(/Update a fact 2 .* Confirmed 24 Nov Closed Brief/);
  });

  it('offers the roles and the people of the workspace as owners, by name alone', async () => {
    const html = await render();
    expect(html).toContain('aria-label="Owner of “Get listed on “PipeLoop alternatives””"');
    expect(html).toContain('<optgroup label="Role"><option value="role:Agency content lead"');
    expect(html).toContain(`<option value="person:${PRIYA}">Priya Shah</option>`);
    expect(html).not.toContain('@');
    expect(db.rpcCalls).toEqual([{ name: 'workspace_people', args: { p_workspace_id: W } }]);
  });

  it('marks what is new and what has a low priority', async () => {
    fixes(
      fix(1, { created_at: '2026-12-04T09:00:00Z', created_by: null }),
      fix(2, { type: 'refresh_page', priority: 'low' }),
    );
    const html = await render();
    expect(rowOf(html, 'Fix 1')).toContain('<span class="tag acc">New</span>');
    expect(rowOf(html, 'Fix 2')).toContain('<span class="tag">Low priority</span>');
    expect(words(html)).toContain('2 fixes for Corvana CRM · 2 open.');
  });

  it('says what will be here before the first fix, and where one comes from', async () => {
    fixes();
    targets();
    const html = await render();
    expect(words(html)).toContain('0 fixes for Corvana CRM · 0 open.');
    expect(words(html)).toContain(
      'No fixes yet Make one from a page that lists rivals and not Corvana, or add your own. The monthly check of corvana.com adds what it finds.',
    );
    expect(html).toContain(`href="${BASE}/sources"`);
    expect(html).not.toContain('<table');
  });
});

describe('the board (F5-09)', () => {
  it('has a column for each status, with its fixes and their dates', async () => {
    const html = await render({ view: 'board' });
    const columns = html.split('<section').slice(1).map(words);
    expect(columns).toHaveLength(4);
    expect(columns[0]).toContain(
      'To do 1 Publish a Corvana vs PipeLoop comparison page Create a comparison page Client marketing · due 10 Jan 2027',
    );
    expect(columns[1]).toContain('In progress 1 Get listed on “PipeLoop alternatives”');
    expect(columns[2]).toContain('Agency developer · due 10 Nov Measuring until 20 Dec');
    expect(columns[3]).toContain('Client Confirmed 24 Nov');
    // A card keeps the board behind its drawer.
    expect(html).toContain(`href="${BASE}/fixes?view=board&amp;fix=${fixId(1)}"`);
    fixes(fix(1));
    expect(words(await render({ view: 'board' }))).toContain('In progress 0 Nothing here.');
  });
});

describe('a suggested “Won” (F5-11)', () => {
  it('stands above the list with what moved, for a person to confirm or put off', async () => {
    fixes(
      fix(1, {
        title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
        status: 'done',
        done_at: '2026-10-14T09:00:00Z',
        evidence: REAL_RISE,
        won_supported: true,
      }),
    );
    targets(...targetsOfFix(1, 6));
    const html = await render();
    expect(words(html)).toContain(
      'Suggested: mark “Get listed on “Top 10 CRM tools for Indian SMEs”” as Won. Presence on the 6 target questions rose from 17 of 288 runs (5.9%) in the 4 weeks before to 49 of 288 (17.0%) in weeks 2 to 5 after. This is a change on the targeted questions, not proof the fix alone caused it.',
    );
    const buttons = html.match(/<button[^>]*name="status"[^>]*>/g) ?? [];
    expect(buttons.map((button) => /value="(\w+)"/.exec(button)?.[1])).toEqual(['later', 'won']);
    // Nothing is won until somebody says so.
    expect(rowOf(html, 'Top 10 CRM tools')).toMatch(/<option value="done" selected="">Done/);
  });

  it('is not there without the evidence', async () => {
    expect(words(await render())).not.toContain('Suggested:');
  });
});

describe('a fix, open (F5-09, F5-10, F5-12)', () => {
  const open = (index: number, extra: Record<string, string> = {}) => render({ fix: fixId(index), ...extra });
  const drawerOf = (html: string) => html.slice(html.indexOf('<dialog class="drawer"'));

  it('shows its brief, its questions with the latest presence, and the way to the answers', async () => {
    fixes(
      ...FIXES.map((row) =>
        row.id === fixId(1) ? { ...row, brief: BRIEF, brief_at: '2026-12-01T08:00:00Z' } : row,
      ),
    );
    cells([1, 'chatgpt', 2], [2, 'chatgpt', 0], [3, 'gemini', 1], [4, 'chatgpt', 1], [9, 'chatgpt', 3]);
    const html = drawerOf(await open(1));
    const text = words(html);
    expect(text).toContain(
      'Get listed on a page Get listed on “PipeLoop alternatives” Agency content lead · In progress · due 20 Dec 2026 · saasreviewhub.com/pipeloop-alternatives',
    );
    expect(text).toContain('Brief Written by AI from this project’s data · updated 1 Dec 2026');
    expect(text).toContain('What to do Ask the editor to add Corvana, and offer a demo account.');
    expect(text).toContain('Why The page is cited in 6 answers and names Briskly and Salesmint.');
    expect(text).toContain('Questions it targets best CRM software for team 1');
    expect(text).toContain(
      'Corvana is named in 4 of 12 runs on these questions in the latest check (33.3%). 12 valid answers of 12 · ChatGPT (gpt-6) and Gemini (no model label disclosed)',
    );
    expect(text).toContain('Outreach note Hello, I write from Northlight Digital');
    // The answers behind it are those that cite its page (F5-09).
    expect(html).toContain(`href="${BASE}/answers?source=${ALTERNATIVES.id}"`);
    expect(html).toContain(`href="${BASE}/answers?prompt=${promptId(1)}"`);
    expect(text).toContain('Regenerate brief');
    expect(text).toContain('Copy brief');
    expect(html).toMatch(/class="btn sm pri" aria-pressed="true">In progress</);
    expect(html).not.toContain('Before and after');
  });

  it('says how long a done fix is measured, and what it found so far', async () => {
    const text = words(drawerOf(await open(3)));
    expect(text).toContain(
      'Found by the site check: corvana.com/pricing answers questions, but no page marks them up as an FAQ.',
    );
    expect(text).toContain(
      'Measuring until 20 Dec 2026. A verdict needs at least 2 weeks of “after” data and 100 runs in each window. Before: 22 of 144 runs (15.3%).',
    );
  });

  it('shows the change with its test, and never that the fix caused it', async () => {
    fixes(
      fix(1, {
        status: 'won',
        done_at: '2026-10-14T09:00:00Z',
        won_at: '2026-11-24T09:00:00Z',
        evidence: REAL_RISE,
        won_supported: true,
      }),
    );
    targets(...targetsOfFix(1, 6));
    expect(words(drawerOf(await open(1)))).toContain(
      'Before and after: real change. Presence on the 6 target questions rose from 17 of 288 runs (5.9%) in the 4 weeks before to 49 of 288 (17.0%) in weeks 2 to 5 after. z eff = 2.82. This is a change on the targeted questions, not proof the fix alone caused it.',
    );
  });

  it('keeps the note of a “Won” without evidence in sight', async () => {
    expect(words(drawerOf(await open(4)))).toContain(
      'Marked as Won with this note: The page shows ₹799 now, and no answer has repeated the old price since.',
    );
  });

  it('puts the note on taking part openly under a thread’s brief, whatever the brief says (F5-14)', async () => {
    fixes(
      fix(1, {
        type: 'community',
        title: 'Reply in the thread',
        page_url: REDDIT.url,
        source_page_id: REDDIT.id,
        brief: { ...BRIEF, outreach: 'I work at Corvana. [your own experience]' },
        brief_at: '2026-12-01T08:00:00Z',
      }),
    );
    const text = words(drawerOf(await open(1)));
    expect(text).toContain('A reply to start from I work at Corvana.');
    expect(text).toContain(
      'Named in the thread: PipeLoop, Briskly. Take part openly: reply as a named person from Corvana, say so, and follow the community’s rules. Never post as a customer or ask others to post for you.',
    );
  });

  it('says that a place is likely paid for, and that it is the agency’s decision (F5-14)', async () => {
    fixes(
      fix(1, {
        brief: { ...BRIEF, payment: 'Featured listings are paid placements.' },
        brief_at: '2026-12-01T08:00:00Z',
      }),
    );
    expect(words(drawerOf(await open(1)))).toContain(
      'Likely paid placement: the page says “Featured listings are paid placements”. Whether to pay for a place is your decision.',
    );
  });

  it('says that a brief is being written, could not be, or is our own wording', async () => {
    const asked = (extra: Partial<SourceRequestRow>) =>
      request({ kind: 'brief', fix_id: fixId(1), fresh: false, ...extra });
    requests(asked({ state: 'running' }));
    let text = words(drawerOf(await open(1)));
    expect(text).toContain('The brief is being written, usually within a minute.');
    expect(text).not.toContain('Write the brief');

    requests(
      asked({
        state: 'failed',
        failure: 'The brief could not be written. Try again in a few minutes.',
        finished_at: '2026-12-05T09:00:00Z',
      }),
    );
    text = words(drawerOf(await open(1)));
    expect(text).toContain('The brief could not be written. Try again in a few minutes.');
    expect(text).toContain('Write the brief');

    requests();
    fixes(fix(1, { brief: { ...BRIEF, source: 'template', model: null }, brief_at: '2026-12-01T08:00:00Z' }));
    text = words(drawerOf(await open(1)));
    expect(text).toContain('Our standard wording: no AI model could write this one · updated 1 Dec 2026');
    expect(text).not.toContain('Written by AI from this project');
  });

  it('opens no drawer for a fix that is not in the list, and closes one onto its own view', async () => {
    for (const other of [fixId(99), 'f1'])
      expect(await render({ fix: other })).not.toContain('class="drawer"');
    expect(await open(1, { view: 'board' })).toContain('class="kanban"');
  });

  it('shows six questions and folds the rest away', async () => {
    targets(...targetsOfFix(1, 9, ['chatgpt']));
    const text = words(drawerOf(await open(1)));
    expect(text).toContain('best CRM software for team 6 on ChatGPT and 3 more best CRM software for team 7');
    targets();
    expect(words(drawerOf(await open(1)))).toContain('It has no target questions');
  });
});

describe('the dialogs', () => {
  const questions = [
    { id: promptId(1), text: 'best CRM', branded: false, paused: false, schedule: 'weekly' },
    { id: promptId(2), text: 'is Corvana any good', branded: true, paused: false, schedule: 'weekly' },
    { id: promptId(3), text: 'cheapest CRM', branded: false, paused: true, schedule: 'weekly' },
  ] as const;
  const people = [{ id: PRIYA, name: 'Priya Shah' }];
  const none = () => undefined;

  it('“Add a fix” offers the eight types, the owners and the questions asked now, due in two weeks', () => {
    const html = renderToStaticMarkup(
      <FixDialog
        workspaceId={W}
        projectId={P}
        people={people}
        questions={questions}
        dueOn="2026-12-19"
        onSaved={none}
        onClose={none}
      />,
    );
    expect(
      html.match(
        /<option value="(get_listed|comparison_page|add_faq|add_schema|update_fact|unblock_crawler|refresh_page|community)"/g,
      ),
    ).toHaveLength(8);
    expect(html).toContain('type="date" name="dueOn" value="2026-12-19"');
    expect(html).toContain('is Corvana any good <span class="tag info">Branded</span>');
    // A paused question gets no answers, so a new fix cannot target it.
    expect(html).not.toContain('cheapest CRM');
    expect(html.match(/type="checkbox" name="engine" checked=""/g)).toHaveLength(4);
    expect(words(html)).toContain(
      'Without target questions nothing is measured, and “Won” will need a note.',
    );
    expect(words(html)).toContain(
      'A brief is written when you save: what to do, why, the questions it targets, and an outline or outreach note.',
    );
  });

  it('“Edit fix” keeps a cited page, a paused target, and the settled questions of a done fix', () => {
    const edit = {
      id: fixId(1),
      title: 'Get listed',
      page: ALTERNATIVES.url,
      pageStays: true,
      dueOn: '2026-12-20',
      notes: 'Ask Meera.',
      ownerRole: 'Freelance writer',
      ownerId: PRIYA,
      promptIds: [promptId(1), promptId(3)],
      engines: ['chatgpt'] as Engine[],
      settled: false,
    };
    const dialog = (settled: boolean) =>
      renderToStaticMarkup(
        <FixDialog
          workspaceId={W}
          projectId={P}
          people={people}
          questions={questions}
          fix={{ ...edit, settled }}
          dueOn={edit.dueOn}
          onSaved={none}
          onClose={none}
        />,
      );
    const html = dialog(false);
    expect(html).toContain('name="ownerRoleBefore" value="Freelance writer"');
    expect(html).toContain('name="targetsChanged" value=""');
    expect(html.match(/<input[^>]*name="page"[^>]*>/)![0]).toContain('disabled=""');
    expect(html).toContain('cheapest CRM');
    expect(html.match(/type="checkbox" name="engine" checked=""/g)).toHaveLength(1);
    expect(words(html)).toContain('24 runs in 4 weeks');
    expect(html).not.toContain('name="type"');
    const done = words(dialog(true));
    expect(done).toContain('Its target questions are settled, since it is done');
    expect(done).not.toContain('best CRM');
  });

  it('“Won” without evidence asks for a note, and says what is missing (F5-11)', () => {
    const html = renderToStaticMarkup(
      <WonDialog workspaceId={W} fixId={fixId(1)} onWon={none} onClose={none} />,
    );
    expect(words(html)).toContain('Mark as Won without evidence?');
    expect(words(html)).toContain(
      'This fix doesn’t have it yet. A person can override with a note, which shows in the client report.',
    );
    expect(html).toMatch(/<textarea[^>]*name="note"[^>]*required=""/);
  });
});
