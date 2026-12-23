import { storedMetricValue, type MetricRow } from '@cq/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckRow, PromptRow } from '../../lib/supabase/database';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { CORVANA, PIPELOOP, WEEK, corvanaTiles } from '../tracking/rows';
import { table } from '../tracking/table';

/*
 * The processed CSV of the answers behind a number (step 09 section 4.7; SP-33): the list's own
 * answers and filters, as derived fields only. The database's side (answers_export returns no answer
 * text, and the same answers as answers_behind) is tested in packages/db; the 360 stored answers'
 * CSV is searched for their text in packages/evidence.
 */

const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const { answersCsvResponse } = await import('../../lib/evidence/export');

const WS = '6f1c2a3b-0000-4000-8000-000000000001';
const PROJECT = '7a2b3c4d-0000-4000-8000-000000000002';
const PROMPT = '9b000000-0000-4000-8000-000000000001';
const DAILY = '9b000000-0000-4000-8000-000000000002';
const LINK = 'a1000000-0000-4000-8000-000000000001';
const ORIGIN = 'https://app.citequotient.com';
const MARKDOWN = 'For small teams, PipeLoop has a simple pipeline and Corvana is an affordable option.';

const prompt = (id: string, extra: Partial<PromptRow> = {}): PromptRow => ({
  id,
  workspace_id: WS,
  project_id: PROJECT,
  text: 'best CRM for small business in India',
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
});

const check = (id: string, version: string, scheduled: string): CheckRow => ({
  id,
  workspace_id: WS,
  project_id: PROJECT,
  prompt_version_id: version,
  scheduled_for: scheduled,
  posted_at: scheduled,
  closed_at: scheduled,
  status: 'complete',
  runs_expected: 12,
  runs_returned: 12,
  is_branded: false,
  created_at: scheduled,
});

const stored = (rows: readonly MetricRow[]) =>
  rows.map((each, index) => ({
    id: index + 1,
    computed_at: '2026-12-02T00:00:00Z',
    ...storedMetricValue({ workspace_id: WS, project_id: PROJECT }, each),
  }));

/** A run as answers_export returns it, plus a phrase and a page title the CSV must never write. */
const exported = (extra: Record<string, unknown> = {}) => ({
  link_id: LINK,
  check_id: 'w1',
  prompt_version_id: PROMPT,
  engine: 'chatgpt',
  run_index: 2,
  answered_at: '2026-11-30T09:05:00Z',
  status: 'ok',
  model_label: 'gpt-6',
  captured_at: '2026-11-30T09:04:00Z',
  extraction_status: 'complete',
  brands: [
    {
      position: 1,
      brand_id: PIPELOOP,
      name: 'PipeLoop',
      role: 'rival',
      sentiment: 'positive',
      phrases: ['simple pipeline'],
    },
    { position: 2, brand_id: CORVANA, name: 'Corvana', role: 'client', sentiment: 'neutral' },
  ],
  citations: [
    {
      position: 1,
      kind: 'website',
      title: 'Top 10 CRM tools for Indian SMEs',
      url: 'https://bestcrmguide.in/top-crm-india',
      source_url: null,
      host: 'bestcrmguide.in',
      site: 'bestcrmguide.in',
      class: 'third_party',
      brand_id: null,
      subtype: 'review_site',
      by: 'learned',
      review_brand_ids: null,
    },
  ],
  no_sources: false,
  cited_not_named: false,
  named_not_cited: true,
  ...extra,
});

let db: FakeDb;

function member() {
  db.on('members', 'select', { data: [{ workspace_id: WS, role: 'member', status: 'active' }], error: null });
  db.on('workspaces', 'select', {
    data: [
      {
        id: WS,
        type: 'agency',
        name: 'Northlight',
        status: 'active',
        billing_country: 'IN',
        plan_id: null,
        deletion_scheduled_for: null,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    error: null,
  });
  db.on('projects', 'select', { data: [{ id: PROJECT, brand_name: 'Corvana CRM' }], error: null });
  db.on('brands', 'select', {
    data: [
      { id: CORVANA, name: 'Corvana', role: 'client' },
      { id: PIPELOOP, name: 'PipeLoop', role: 'rival' },
    ],
    error: null,
  });
  db.on(
    'prompts',
    'select',
    table([prompt(PROMPT), prompt(DAILY, { text: 'CRM with WhatsApp', schedule: 'daily' })]),
  );
  db.on('metric_values', 'select', table(stored(corvanaTiles())));
  db.on(
    'checks',
    'select',
    table([check('w1', PROMPT, `${WEEK}T09:00:00.000Z`), check('d1', DAILY, `${WEEK}T02:00:00.000Z`)]),
  );
  return { supabase: db.client, userId: 'u1' };
}

const params = (query = '') => new URLSearchParams(query);

/** As many answers as one request returns. */
const fullPage = () =>
  Array.from({ length: 1000 }, (_, index) =>
    exported({ link_id: `a1000000-0000-4000-8000-${String(index).padStart(12, '0')}` }),
  );

/** The CSV's rows as header → value records (quotes and commas only, as the file has). */
function rows(csv: string): Record<string, string>[] {
  const lines = csv
    .trimEnd()
    .split('\r\n')
    .map((line) => line.match(/("(?:[^"]|"")*"|[^,]*)(,|$)/g) ?? []);
  const cells = lines.map((line) =>
    line
      .map((cell) => cell.replace(/,$/, ''))
      .map((cell) => (cell.startsWith('"') ? cell.slice(1, -1).replace(/""/g, '"') : cell))
      .slice(0, -1),
  );
  const [header = [], ...body] = cells;
  return body.map((values) => Object.fromEntries(header.map((name, index) => [name, values[index] ?? ''])));
}

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
});

describe('the processed CSV of the answers behind a number (section 4.7, SP-33)', () => {
  it('answers 401 without a session and 404 for a workspace or project that is not the caller’s', async () => {
    expect(
      (await answersCsvResponse({ supabase: db.client, userId: null }, WS, PROJECT, params(), ORIGIN)).status,
    ).toBe(401);
    expect(db.queries).toEqual([]);
    const caller = member();
    const other = '6f1c2a3b-0000-4000-8000-000000000009';
    expect((await answersCsvResponse(caller, other, PROJECT, params(), ORIGIN)).status).toBe(404);
    expect((await answersCsvResponse(caller, WS, 'not-a-uuid', params(), ORIGIN)).status).toBe(404);
    expect(db.rpcCalls).toEqual([]);
  });

  it('lists the week’s answers as their brands, labels, sources and flags, never their text', async () => {
    const caller = member();
    db.onRpc('answers_export', {
      data: [
        exported(),
        exported({
          link_id: 'a1000000-0000-4000-8000-000000000002',
          check_id: 'd1',
          prompt_version_id: DAILY,
          run_index: 1,
          status: null,
          model_label: null,
          captured_at: null,
          extraction_status: null,
          brands: null,
          citations: null,
          no_sources: null,
          cited_not_named: null,
          named_not_cited: null,
        }),
      ],
      error: null,
    });
    const response = await answersCsvResponse(caller, WS, PROJECT, params(`week=${WEEK}`), ORIGIN);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="corvana-crm-answers-2026-11-30.csv"',
    );
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    // The list's checks: the weekly prompt's check and the daily prompt's days of the week.
    expect(db.rpcCalls).toEqual([
      {
        name: 'answers_export',
        args: {
          p_project_id: PROJECT,
          p_check_ids: ['w1', 'd1'],
          p_engine: null,
          p_brand_id: null,
          p_phrase: null,
          p_run: null,
          p_flag: null,
          p_limit: 1000,
          p_offset: 0,
          p_link_ids: null,
        },
      },
    ]);
    const text = await response.text();
    const [answered, missing] = rows(text);
    expect(answered).toEqual({
      Week: WEEK,
      'Checked on': WEEK,
      Prompt: 'best CRM for small business in India',
      'Branded prompt': 'No',
      Intent: 'Discovery',
      Language: 'English',
      Country: 'India',
      Engine: 'ChatGPT',
      Run: '2 of 3',
      'Model label': 'gpt-6',
      'Captured (UTC)': '2026-11-30 09:04',
      Answer: 'Answered',
      Extraction: 'Extracted',
      'Corvana named': 'Yes',
      'Corvana position': '2',
      'Corvana sentiment': 'Neutral',
      'Brands in order': '1. PipeLoop (Rival · Positive); 2. Corvana (Client · Neutral)',
      Sources: '1',
      'Sources in order': '1. bestcrmguide.in/top-crm-india (Third party · review site)',
      'Cited but not named': 'No',
      'Named but not cited': 'Yes',
      'No sources shown': 'No',
      'Evidence card': `${ORIGIN}/w/${WS}/projects/${PROJECT}/answers/${LINK}`,
    });
    expect(missing).toMatchObject({
      Prompt: 'CRM with WhatsApp',
      Run: 'Daily check',
      'Model label': '',
      Answer: 'Not returned',
      'Brands in order': '',
    });
    // Nothing of the answer: no phrase quoted from it, no cited page's title, no text (SP-33).
    for (const absent of ['simple pipeline', 'Top 10 CRM tools', MARKDOWN.slice(0, 30), '{', '":'])
      expect(text).not.toContain(absent);
    // The project's own rows, read with the person's own session.
    const project = db.queriesOn('projects', 'select').at(-1);
    expect(project && filterValue(project, 'eq', 'workspace_id')).toBe(WS);
    expect(project && filterValue(project, 'neq', 'status')).toBe('archived');
  });

  it('keeps the list’s filters, and reads every page of a long list', async () => {
    const caller = member();
    const page = fullPage();
    // A full page, then the last answer.
    db.onRpc('answers_export', (args) => ({ data: args.p_offset === 0 ? page : [exported()], error: null }));
    const response = await answersCsvResponse(
      caller,
      WS,
      PROJECT,
      params(
        `week=${WEEK}&engine=chatgpt&run=2&flag=named_not_cited&brand=${PIPELOOP}&phrase=simple+pipeline&page=3`,
      ),
      ORIGIN,
    );
    expect(db.rpcCalls.map((call) => call.args)).toEqual([
      expect.objectContaining({
        p_engine: 'chatgpt',
        p_run: 2,
        p_flag: 'named_not_cited',
        p_brand_id: PIPELOOP,
        p_phrase: 'simple pipeline',
        p_limit: 1000,
        p_offset: 0,
      }),
      expect.objectContaining({ p_offset: 1000 }),
    ]);
    // Every answer, whatever page of the list the address was on.
    expect(rows(await response.text())).toHaveLength(1001);
  });

  it('lists the answers that cite a page, each in the week of its own check (step 12, F5-01)', async () => {
    const caller = member();
    const page = 'c0000000-0000-4000-8000-000000000001';
    db.on('checks', 'select', table([check('w1', PROMPT, '2026-11-23T09:00:00.000Z')]));
    db.on(
      'source_snapshots',
      'select',
      table([{ project_id: PROJECT, window_from: '2026-11-06', window_to: '2026-12-06' }]),
    );
    db.on(
      'source_pages',
      'select',
      table([
        {
          id: page,
          project_id: PROJECT,
          url: 'https://saasreviewhub.com/pipeloop-alternatives',
          title: `PipeLoop alternatives: ${'x'.repeat(200)}`,
          site: 'saasreviewhub.com',
          class: 'third_party',
          link_ids: [LINK],
        },
      ]),
    );
    db.onRpc('answers_export', { data: [exported()], error: null });
    const response = await answersCsvResponse(caller, WS, PROJECT, params(`source=${page}`), ORIGIN);
    expect(db.rpcCalls.map((call) => call.args)).toEqual([
      expect.objectContaining({ p_check_ids: ['w1'], p_link_ids: [LINK] }),
    ]);
    expect(rows(await response.text()).map((row) => row.Week)).toEqual(['2026-11-23']);
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="corvana-crm-answers-citing-pipeloop-alternatives-${'x'.repeat(36)}-2026-11-06.csv"`,
    );
  });

  it('says there is nothing to download before the first numbers, and fails without guessing', async () => {
    const caller = member();
    db.on('metric_values', 'select', { data: [], error: null });
    const none = await answersCsvResponse(caller, WS, PROJECT, params(), ORIGIN);
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: 'no_answers_yet' });

    const failing = member();
    db.onRpc('answers_export', { data: null, error: { message: 'boom' } });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = await answersCsvResponse(failing, WS, PROJECT, params(`week=${WEEK}`), ORIGIN);
    expect(failed.status).toBe(500);
    expect(error).toHaveBeenCalledWith('Could not read answers: boom');

    // A list that never ends is an error, not an endless download.
    const endless = member();
    const page = fullPage();
    db.onRpc('answers_export', { data: page, error: null });
    const capped = await answersCsvResponse(endless, WS, PROJECT, params(`week=${WEEK}`), ORIGIN);
    expect(capped.status).toBe(500);
    expect(db.rpcCalls.filter((call) => call.name === 'answers_export').length).toBe(1 + 50);
    expect(error).toHaveBeenLastCalledWith('More than 50000 answers behind one number');
    error.mockRestore();
  });
});
