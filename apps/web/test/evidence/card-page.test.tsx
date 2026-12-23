import type { EvidenceRecord, RunInput } from '@cq/evidence';
import { SAMPLE_IDS, SAMPLE_RECORD, SAMPLE_RUNS } from '@cq/evidence/sample';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerBehindRow, CheckRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { table } from '../tracking/table';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';

/*
 * The evidence card at its permalink (step 09 sections 4.1, 4.3 and 4.4; F3-01 to F3-15), rendered
 * as the server renders it from `evidence_answer` and the runs `answers_behind` lists.
 */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ requireProject: vi.fn() }));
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

const { default: Evidence } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/answers/[linkId]/page');

const W = SAMPLE_IDS.workspace;
const P = SAMPLE_IDS.project;
const [RUN_1, RUN_2, RUN_3] = SAMPLE_IDS.runs;
const BASE = `/w/${W}/projects/${P}`;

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

/** A run as `answers_behind` lists it. */
function behind(
  run: RunInput,
  record: EvidenceRecord,
  extra: Partial<AnswerBehindRow> = {},
): AnswerBehindRow {
  return {
    link_id: run.linkId,
    check_id: record.link.check_id ?? '',
    prompt_version_id: record.prompt.id,
    engine: record.link.engine,
    run_index: run.run,
    answer_id: `answer-${run.run}`,
    answered_at: '2026-12-07T05:12:00Z',
    status: run.status,
    model_label: run.modelLabel,
    captured_at: '2026-12-07T05:12:00Z',
    markdown: 'Stored answer.',
    extraction_status: run.extractionStatus,
    brands: run.brands ? [...run.brands] : null,
    citations: run.citations ? [...run.citations] : null,
    no_sources: run.citations?.length === 0,
    cited_not_named: false,
    named_not_cited: false,
    total: 3,
    ...extra,
  };
}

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
  db.onRpc('evidence_answer', { data: SAMPLE_RECORD, error: null });
  // Listed newest first, as the list does; the card puts them in run order.
  db.onRpc('answers_behind', {
    data: [...SAMPLE_RUNS].reverse().map((run) => behind(run, SAMPLE_RECORD)),
    error: null,
  });
  // The card renders from our stored copy only (F3-15): any fetch is a failure.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('The evidence card fetched something');
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const params = (linkId: string, query: Record<string, string> = {}) => ({
  params: Promise.resolve({ workspaceId: W, projectId: P, linkId }),
  searchParams: Promise.resolve(query),
});

/** The page's words, a space between elements. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('the evidence card at its permalink (F3-10)', () => {
  it('shows F3’s sample card: header, answer, brands, sources, flags and searches', async () => {
    const html = renderToStaticMarkup(await Evidence(params(RUN_2)));
    expect(db.rpcCalls).toEqual([
      { name: 'evidence_answer', args: { p_project_id: P, p_link_id: RUN_2 } },
      {
        name: 'answers_behind',
        args: {
          p_project_id: P,
          p_check_ids: [SAMPLE_IDS.check],
          p_engine: 'chatgpt',
          p_limit: 3,
          p_offset: 0,
        },
      },
      // ChatGPT's answers have no results page to take (section 4.3): no screenshot section.
      { name: 'answer_screenshot', args: { p_link_id: RUN_2 } },
    ]);
    const page = text(html);
    expect(page).toContain('Evidence “best CRM for small business in India”');
    expect(page).not.toContain('Screenshot of the results page');
    // The server writes UTC; the browser swaps in the viewer's zone ("10:42 IST" in India).
    expect(page).toContain('ChatGPT · run 2 of 3 · 7 December 2026, 05:12 UTC · gpt-6 · India · English');
    expect(html).toContain('<time dateTime="2026-12-07T05:12:00Z">');
    expect(page).toContain('Run 1 Run 2 Run 3 Compare runs');
    expect(html).toContain(`<a aria-current="page" href="${BASE}/answers/${RUN_2}">Run 2</a>`);
    expect(html).toContain(`href="${BASE}/answers/${RUN_2}?view=compare"`);
    expect(html).toContain('<span class="bm c" title="Corvana · client">Corvana</span>');
    // A brand the project does not track opens F4's queue, in the week of this answer (S09-05).
    const queue = `${BASE}/competitors?week=2026-12-07&amp;name=Ledgerly#new-brands`;
    expect(html).toContain(`<a class="bm u" href="${queue}"`);
    expect(html).toContain(`<td><a href="${queue}">Unknown, sent to review</a></td>`);
    expect(page).toContain('5 Ledgerly Unknown, sent to review Neutral No phrase kept');
    expect(page).toContain('Sources (5)');
    expect(page).toContain('5 Google Business Profile: Briskly Technologies Rival profile');
    // A website's class can be changed on Project setup (section 4.6); a business profile has no domain.
    expect(html).toContain(`href="${BASE}/setup?relabel=bestcrmguide.in#domain-labels"`);
    expect(html).toContain(`href="${BASE}/setup?relabel=pipeloop.com#domain-labels"`);
    expect(page).toContain('Relabel bestcrmguide.in');
    expect(html.match(/>Relabel</g)).toHaveLength(4);
    expect(page).toContain('Corvana is named and its own page is cited.');
    expect(page).toContain('Searches ChatGPT ran behind this answer best CRM software India 2026');
    expect(page).toContain('Copy permalink');
    expect(page).toContain(
      'Rendered from our stored copy, never fetched live. Raw answers are never exported.',
    );
    // Back to the check's answers on this engine.
    expect(html).toContain(`href="${BASE}/answers?engine=chatgpt&amp;check=${SAMPLE_IDS.check}"`);
  });

  it('flags a run that cites the client’s page without naming it', async () => {
    db.onRpc('evidence_answer', {
      data: {
        ...SAMPLE_RECORD,
        link: { ...SAMPLE_RECORD.link, id: RUN_1, run_index: 1 },
        extraction: { ...SAMPLE_RECORD.extraction!, cited_not_named: true, brands: [] },
      },
      error: null,
    });
    const page = text(renderToStaticMarkup(await Evidence(params(RUN_1))));
    expect(page).toContain(
      'Your page corvana.com/features/whatsapp was cited, but this answer never names Corvana.',
    );
  });

  it('compares the runs: “Corvana named in 2 of 3 runs; sources overlap 40%”', async () => {
    const html = renderToStaticMarkup(await Evidence(params(RUN_2, { view: 'compare' })));
    const page = text(html);
    expect(page).toContain('Corvana named in 2 of 3 runs; sources overlap 40%.');
    expect(page).toContain('Run 1 Not named PipeLoop Briskly corvana.com · pipeloop.com');
    expect(page).toContain('Run 3 Named #1 Corvana PipeLoop No sources shown');
    expect(html).toContain(`<a aria-current="page" href="${BASE}/answers/${RUN_2}?view=compare">`);
    // The header drops the run and its time.
    expect(page).toContain('ChatGPT · gpt-6 · India · English');
    expect(page).not.toContain('Copy permalink');
  });

  it('compares a daily prompt’s last 3 days, each day a run', async () => {
    const daily: EvidenceRecord = {
      ...SAMPLE_RECORD,
      prompt: { ...SAMPLE_RECORD.prompt, schedule: 'daily' },
    };
    db.onRpc('evidence_answer', { data: daily, error: null });
    const checks: CheckRow[] = ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'].map((day, index) => ({
      id: index === 2 ? SAMPLE_IDS.check : `c0000000-0000-4000-8000-00000000010${index}`,
      workspace_id: W,
      project_id: P,
      prompt_version_id: SAMPLE_RECORD.prompt.id,
      scheduled_for: `${day}T05:00:00.000Z`,
      posted_at: `${day}T05:00:00.000Z`,
      closed_at: `${day}T06:00:00.000Z`,
      status: 'complete',
      runs_expected: 4,
      runs_returned: 4,
      is_branded: false,
      created_at: `${day}T05:00:00.000Z`,
    }));
    db.on('checks', 'select', table(checks));
    db.onRpc('answers_behind', (args) => ({
      data: (args.p_check_ids as string[]).map((checkId, index) =>
        behind({ ...SAMPLE_RUNS[index]!, run: 1 }, daily, { check_id: checkId }),
      ),
      error: null,
    }));
    const html = renderToStaticMarkup(await Evidence(params(RUN_2)));
    expect(db.rpcCalls[1]?.args.p_check_ids).toEqual([
      'c0000000-0000-4000-8000-000000000100',
      'c0000000-0000-4000-8000-000000000101',
      SAMPLE_IDS.check,
    ]);
    const page = text(html);
    expect(page).toContain('ChatGPT · daily check ·');
    expect(page).toContain('5 Dec 2026 6 Dec 2026 7 Dec 2026 Compare runs');
  });

  it('is “not found” for a link outside this project, a malformed link, or someone outside the workspace', async () => {
    db.onRpc('evidence_answer', { data: null, error: null });
    await expect(Evidence(params(RUN_3))).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(1);

    await expect(Evidence(params('A01_chatgpt_r1'))).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(1);

    access.requireWorkspace.mockRejectedValueOnce(new Error('not-found'));
    await expect(Evidence(params(RUN_2))).rejects.toThrow('not-found');
    expect(access.requireWorkspace).toHaveBeenLastCalledWith(W, `/w/${W}/projects/${P}/answers/${RUN_2}`);
    expect(db.rpcCalls).toHaveLength(1);
  });

  it('says what a run returned instead of an answer, and loads nothing from outside', async () => {
    db.onRpc('evidence_answer', {
      data: {
        ...SAMPLE_RECORD,
        answer: {
          ...SAMPLE_RECORD.answer!,
          markdown:
            'Try ![logo](https://tracker.example/pixel.gif) <script>alert(1)</script><iframe src="https://x.example">',
        },
        extraction: null,
      },
      error: null,
    });
    const html = renderToStaticMarkup(await Evidence(params(RUN_2)));
    for (const tag of ['<img', '<script', '<iframe', '<form', '<style'])
      expect(html.toLowerCase()).not.toContain(tag);
    expect(text(html)).toContain('Brands and sources are not extracted yet.');
    expect(fetch).not.toHaveBeenCalled();

    db.onRpc('evidence_answer', { data: { ...SAMPLE_RECORD, answer: null, extraction: null }, error: null });
    expect(text(renderToStaticMarkup(await Evidence(params(RUN_2))))).toContain(
      'No answer came back for this run. It is left out of every percentage.',
    );
  });
});

describe('screenshots on request (section 4.3; F3-12)', () => {
  /** An AI Mode answer, whose results page DataForSEO holds for 7 days. */
  const aiMode: EvidenceRecord = { ...SAMPLE_RECORD, link: { ...SAMPLE_RECORD.link, engine: 'ai_mode' } };
  const offer = (extra: Record<string, unknown> = {}) => ({
    data: {
      offer_ends: '2026-12-14T04:12:00Z',
      open: true,
      used: 3,
      cap: 50,
      price_micros: 4000,
      currency: 'USD',
      latest: null,
      ...extra,
    },
    error: null,
  });
  const latest = (state: string, extra: Record<string, unknown> = {}) => ({
    id: '5c000000-0000-4000-8000-000000000001',
    state,
    requested_at: '2026-12-08T09:00:00Z',
    finished_at: state === 'done' || state === 'failed' ? '2026-12-08T09:00:40Z' : null,
    image_type: state === 'done' ? 'image/png' : null,
    failure: state === 'failed' ? 'DataForSEO did not answer.' : null,
    ...extra,
  });
  const card = async () => {
    const html = renderToStaticMarkup(await Evidence(params(RUN_2)));
    return { html, page: text(html) };
  };

  beforeEach(() => {
    db.onRpc('evidence_answer', { data: aiMode, error: null });
  });

  it('offers a screenshot within DataForSEO’s window, with its price and the month’s count', async () => {
    db.onRpc('answer_screenshot', offer());
    const { html, page } = await card();
    expect(page).toContain('Screenshot of the results page');
    expect(page).toContain(
      'Request screenshot A picture of Google’s results page from DataForSEO’s copy, at $0.004 each. It can be asked for until',
    );
    expect(page).toContain('3 of 50 taken this month.');
    expect(html).toContain('<time dateTime="2026-12-14T04:12:00Z">');
    expect(html).toContain(`<input type="hidden" name="linkId" value="${RUN_2}"/>`);
    expect(html).toContain(`<input type="hidden" name="workspaceId" value="${W}"/>`);
    // Nothing is taken until a member asks: no image, and nothing fetched.
    expect(html).not.toContain('<img');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says when the window has closed, or the month’s screenshots are used, instead of the button', async () => {
    db.onRpc('answer_screenshot', offer({ open: false }));
    let { page } = await card();
    expect(page).toContain('DataForSEO kept this results page until');
    expect(page).toContain(
      'so a screenshot can no longer be taken. The answer above is our own stored copy.',
    );
    expect(page).not.toContain('Request screenshot');

    db.onRpc('answer_screenshot', offer({ used: 50 }));
    ({ page } = await card());
    expect(page).toContain('This workspace has taken its 50 screenshots this month.');
    expect(page).not.toContain('Request screenshot');
  });

  it('shows a request on its way, a failed one with the reason, and a taken one', async () => {
    db.onRpc('answer_screenshot', offer({ latest: latest('running') }));
    let { html, page } = await card();
    expect(page).toContain('Screenshot requested');
    expect(page).toContain('appears here when it is ready.');
    expect(html).not.toContain('<form');

    db.onRpc('answer_screenshot', offer({ latest: latest('failed') }));
    ({ page } = await card());
    expect(page).toContain('The last screenshot could not be taken. DataForSEO did not answer.');
    expect(page).toContain('Ask again');

    // Taken, read from our own storage through the workspace's own route.
    vi.stubEnv('NODE_ENV', 'development');
    db.onRpc('answer_screenshot', offer({ latest: latest('done') }));
    ({ html, page } = await card());
    const image = `/api/workspaces/${W}/projects/${P}/screenshots/5c000000-0000-4000-8000-000000000001`;
    expect(html).toContain(
      `<img src="${image}" alt="Screenshot of the Google results page this answer came from"`,
    );
    expect(page).toContain('from DataForSEO’s copy of this check.');
    expect(page).not.toContain('Request screenshot');
    expect(fetch).not.toHaveBeenCalled();

    // Deployed without the web app's storage key: said in words, not a broken image.
    vi.stubEnv('NODE_ENV', 'production');
    ({ html, page } = await card());
    expect(html).not.toContain('<img');
    expect(page).toContain(
      'cannot be shown here yet: this server has no access to the storage it is kept in.',
    );
  });

  it('asks nothing about screenshots when comparing runs', async () => {
    db.onRpc('answer_screenshot', offer());
    renderToStaticMarkup(await Evidence(params(RUN_2, { view: 'compare' })));
    expect(db.rpcCalls.map((call) => call.name)).not.toContain('answer_screenshot');
  });
});
