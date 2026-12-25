import { storedMetricValue, type Engine, type MetricRow } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PromptRow } from '../../lib/supabase/database';
import type * as ProjectsModule from '../../lib/workspaces/projects';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { usageRow } from '../workspaces/plan-rows';
import { CORVANA, PIPELOOP, rate, row, state } from './rows';
import { table } from './table';

/*
 * The prompt screen as the server renders it (step 08 sections 4.3, 4.5 and 5; F2-02 to F2-05,
 * F2-12, F2-17, F2-20): section 5's prompt table, the sensitivity banner and the plan's room.
 */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({
  requireProject: vi.fn(),
  fetchPromptVersions: vi.fn(),
  fetchClientAliases: vi.fn(),
}));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', async (original) => ({
  ...(await original<typeof ProjectsModule>()),
  ...projects,
}));
vi.mock('../../app/(app)/actions', () => ({
  addPromptAction: vi.fn(),
  editPromptAction: vi.fn(),
  promptStatusAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  useRouter: () => ({ push: vi.fn() }),
}));

const { default: PromptsPage } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/prompts/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const id = (n: number) => `9b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const summary: WorkspaceSummary = {
  id: W,
  type: 'agency',
  name: 'Northlight Digital',
  status: 'active',
  billingCountry: 'IN',
  planId: 'starter',
  deletionScheduledFor: null,
  createdAt: '2026-12-01T00:00:00Z',
  role: 'member',
};

function prompt(n: number, text: string, extra: Partial<PromptRow> = {}): PromptRow {
  return {
    id: id(n),
    workspace_id: W,
    project_id: P,
    text,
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

const VERSIONS = [
  prompt(1, 'best CRM for small business in India'),
  prompt(2, 'Corvana vs PipeLoop', { intent: 'comparison', is_branded: true }),
  prompt(3, 'CRM with WhatsApp integration', { intent: 'problem' }),
  prompt(4, 'CRM under ₹1,000 a month', { intent: 'price' }),
  prompt(5, 'छोटे व्यवसाय के लिए सबसे अच्छा CRM', { language: 'hi' }),
  prompt(6, 'cheapest CRM in India', { status: 'paused' }),
  prompt(7, 'CRM for startups', { superseded_at: '2026-12-02T00:00:00Z' }),
  prompt(8, 'best CRM for startups in India', {
    version: 2,
    supersedes_id: id(7),
    created_at: '2026-12-02T00:00:00Z',
  }),
];

/** Section 5's prompt table: runs naming Corvana per engine in the latest check. */
const TABLE: Record<number, readonly (number | 'no_ai_overview')[]> = {
  1: [2, 0, 3, 1],
  2: [3, 3, 3, 2],
  3: [0, 0, 'no_ai_overview', 1],
  4: [1, 0, 2, 0],
};
const ENGINE_ORDER: readonly Engine[] = ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'];

function cellRows(): MetricRow[] {
  return Object.entries(TABLE).flatMap(([n, counts]) =>
    counts.flatMap((named, index) => {
      const scope = {
        grain: 'prompt' as const,
        check_id: `c${n}`,
        checked_on: '2026-12-01',
        prompt_id: id(Number(n)),
        engine: ENGINE_ORDER[index]!,
        branded: n === '2',
      };
      if (named === 'no_ai_overview') return [row('mention_rate', state('no_ai_overview'), scope)];
      return [
        row('mention_rate', rate(named, 3), scope),
        row('cell', rate(3, 1), {
          ...scope,
          brand_id: null,
          detail: {
            winners: named >= 2 ? ['corvana'] : ['pipeloop'],
            brands: [
              { key: 'corvana', name: 'Corvana' },
              { key: 'pipeloop', name: 'PipeLoop' },
            ],
            client_label: named >= 2 ? 'strong' : named === 1 ? 'weak' : 'missing',
          },
        }),
      ];
    }),
  );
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
    name: 'Corvana CRM',
    market: 'IN',
    language: 'en',
    status: 'active',
    domain: 'corvana.com',
    activePrompts: 7,
  });
  projects.fetchPromptVersions.mockResolvedValue(VERSIONS);
  projects.fetchClientAliases.mockResolvedValue([{ alias: 'Corvana' }]);
  db.on('brands', 'select', {
    data: [
      { id: CORVANA, name: 'Corvana', role: 'client' },
      { id: PIPELOOP, name: 'PipeLoop', role: 'rival' },
    ],
    error: null,
  });
  db.onRpc('plan_usage', {
    data: [usageRow('starter', '2026-12-01T00:00:00Z', { prompts_used: 27 })],
    error: null,
  });
  db.on('metric_values', 'select', table(stored([row('mention_rate', rate(112, 294)), ...cellRows()])));
});

const params = {
  params: Promise.resolve({ workspaceId: W, projectId: P }),
  searchParams: Promise.resolve({}),
};

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('the prompt screen (step 08 sections 4.3 and 4.5)', () => {
  it('heads the page with the counts and the workspace’s room, and warns below 25 prompts (F2-05)', async () => {
    const page = text(renderToStaticMarkup(await PromptsPage(params)));
    expect(page).toContain(
      '5 non-branded and 1 branded prompts for Corvana · 1 paused · 27 of 100 prompts used across the workspace',
    );
    expect(page).toContain('Fewer than 25 non-branded prompts');
    expect(page).toContain('Add 20 to reach 11.4 points.');
    expect(page).toContain('Copy CSV');
    // Agency Starter has no daily prompts, so the dialogs offer daily as an upgrade.
    expect(page).toContain('Daily (Agency Growth)');
    expect(page).toContain('73 of 100 prompts left on your plan.');
  });

  it('blocks a new prompt at the plan’s limit, with the way to upgrade for the Owner alone (F8-08)', async () => {
    db.onRpc('plan_usage', {
      data: [usageRow('starter', '2026-12-01T00:00:00Z', { prompts_used: 100 })],
      error: null,
    });
    const upgrade = `<a class="btn sm" href="/w/${W}/billing">Upgrade</a>`;
    const asMember = renderToStaticMarkup(await PromptsPage(params));
    expect(text(asMember)).toContain(
      'You’ve used all 100 prompts on Agency Starter. Tracking keeps running; new prompts wait for an upgrade, or pause one to make room.',
    );
    expect(asMember).not.toContain(upgrade);
    const owner = { ...summary, role: 'owner' as const };
    access.requireWorkspace.mockResolvedValue({
      user: { id: 'u1', email: 'priya@northlight.example', name: 'Priya Shah' },
      workspace: owner,
      workspaces: [owner],
    });
    expect(renderToStaticMarkup(await PromptsPage(params))).toContain(upgrade);
  });

  it('shows section 5’s “k of 3” cells, coloured by who wins, each opening its answers (F2-12, F2-17)', async () => {
    const html = renderToStaticMarkup(await PromptsPage(params));
    const answers = (check: string, engine: Engine) =>
      `href="/w/${W}/projects/${P}/answers?engine=${engine}&amp;check=${check}"`;
    expect(html).toContain(answers('c1', 'chatgpt'));
    expect(html).toContain(answers('c3', 'ai_mode'));
    const rowText = (needle: string) => {
      const start = html.indexOf(needle);
      return text(html.slice(start, html.indexOf('</tr>', start)));
    };
    expect(rowText('best CRM for small business in India')).toContain('2 of 3 0 of 3 3 of 3 1 of 3');
    expect(rowText('Corvana vs PipeLoop')).toContain('Branded · reported apart');
    expect(rowText('Corvana vs PipeLoop')).toContain('3 of 3 3 of 3 3 of 3 2 of 3');
    expect(rowText('CRM with WhatsApp integration')).toContain('0 of 3 0 of 3 No AI Overview 1 of 3');
    expect(rowText('CRM under ₹1,000 a month')).toContain('1 of 3 0 of 3 2 of 3 0 of 3');
    expect(html).toContain('class="kcell lbl-weak"');
    expect(html).toContain('class="kcell lbl-missing"');
    expect(html).toContain('class="kcell lbl-strong"');
    expect(html).toContain('title="Corvana named in 2 of 3 runs. Winner: Corvana."');
    expect(html).toContain('<span class="kcell na">No AI Overview</span>');
  });

  it('marks prompts not checked yet, paused ones, Hindi text and an edited prompt’s versions', async () => {
    const html = renderToStaticMarkup(await PromptsPage(params));
    const page = text(html);
    expect(page).toContain('Queued Queued Queued Queued');
    expect(page).toContain('Paused Paused Paused Paused');
    expect(html).toContain('class="dev" lang="hi"');
    expect(page).toContain('v2');
    expect(page).toContain('Version history (2)');
    expect(page).toContain('CRM for startups');
    // Every read is the member's own session, of this project only, and never an answer (SP-33).
    for (const query of db.queriesOn('metric_values'))
      expect(query.filters).toContainEqual(['eq', 'project_id', P]);
    expect(db.queriesOn('answers')).toHaveLength(0);
    expect(page).toContain('Each cell shows how many of the 3 runs named Corvana in the latest check');
  });
});
