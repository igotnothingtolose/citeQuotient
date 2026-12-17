import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CitedDomainRow, DomainLabelRow, ExtractionRecomputeRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, filterValue, type FakeDb } from './fake-db';

/*
 * Project setup's Domain labels card (step 09 section 4.6; F3-14), as the server renders it: every
 * cited domain with its class and why, the project's labels, the relabel form, and whether past
 * answers are being classified again.
 */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ requireProject: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', () => projects);
vi.mock('../../app/(app)/actions', () => ({ aliasAction: vi.fn(), domainLabelAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  useRouter: () => ({ push: vi.fn() }),
}));

const { default: ProjectSetup } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/setup/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const CLIENT = 'b0000000-0000-4000-8000-000000000004';
const PIPELOOP = 'b0000000-0000-4000-8000-000000000001';
const LABEL = 'd0000000-0000-4000-8000-000000000001';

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

const props = (searchParams: Record<string, string | string[]> = {}) => ({
  params: Promise.resolve({ workspaceId: W, projectId: P }),
  searchParams: Promise.resolve(searchParams),
});

function cited(site: string, overrides: Partial<CitedDomainRow> = {}): CitedDomainRow {
  return {
    site,
    class: 'third_party',
    brand_id: null,
    subtype: null,
    classified_by: 'default',
    answers: 2,
    urls: 2,
    ...overrides,
  };
}

const labelRow: DomainLabelRow = {
  id: LABEL,
  workspace_id: W,
  project_id: P,
  domain: 'amazon.in',
  class: 'third_party',
  brand_id: null,
  subtype: 'marketplace',
  created_at: '2026-12-10T09:00:00Z',
};

let db: FakeDb;

function withDomains(
  rows: CitedDomainRow[],
  labels: DomainLabelRow[] = [],
  recompute: ExtractionRecomputeRow[] = [],
) {
  db.onRpc('cited_domains', { data: rows, error: null });
  db.on('project_domain_labels', 'select', { data: labels, error: null });
  db.on('extraction_recomputes', 'select', { data: recompute, error: null });
}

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
  db.on('projects', 'select', { data: [{ id: P, workspace_id: W }], error: null });
  // The client brand alone when asked for it (the Aliases card), every brand otherwise.
  db.on('brands', 'select', (query) => ({
    data:
      filterValue(query, 'eq', 'role') === 'client'
        ? [{ id: CLIENT, workspace_id: W, name: 'Corvana' }]
        : [
            { id: CLIENT, name: 'Corvana', role: 'client' },
            { id: PIPELOOP, name: 'PipeLoop', role: 'rival' },
          ],
    error: null,
  }));
  db.on('project_domains', 'select', {
    data: [{ domain: 'corvana.com', final_domain: null, is_primary: true }],
    error: null,
  });
  withDomains([]);
});

describe('the Domain labels card (section 4.6)', () => {
  it('lists every cited domain with its class, why, and the answers citing it', async () => {
    withDomains(
      [
        cited('bestcrmguide.in', { answers: 9 }),
        cited('pipeloop.com', { class: 'rival', brand_id: PIPELOOP, classified_by: 'rival_domain' }),
        cited('corvana.com', { class: 'own', brand_id: CLIENT, classified_by: 'own_domain' }),
        cited('reddit.com', { class: 'community', classified_by: 'community_list' }),
        cited('amazon.in', { subtype: 'marketplace', classified_by: 'label' }),
      ],
      [labelRow],
    );
    const html = renderToStaticMarkup(await ProjectSetup(props()));
    expect(db.rpcCalls).toContainEqual({ name: 'cited_domains', args: { p_project_id: P } });
    expect(html).toContain('id="domain-labels"');
    expect(html).toContain('Domain labels');
    expect(html).toContain('How sources are classified for this project. Changes recompute past answers.');
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('bestcrmguide.in Third party On no list: third party 9 Relabel bestcrmguide.in');
    expect(text).toContain('pipeloop.com Rival · PipeLoop Rival domain 2');
    expect(text).toContain('corvana.com Own Project domain 2');
    expect(text).toContain('reddit.com Community Community list 2');
    expect(text).toContain('amazon.in Third party · marketplace Your label 2');
    // The project's label, with a way to remove it.
    expect(text).toContain('Your labels');
    expect(text).toContain('amazon.in Third party · marketplace Remove label of amazon.in');
    expect(html).toContain(`name="labelId" value="${LABEL}"`);
    // The relabel form: the four classes, the project's rival and the third-party sub-types.
    for (const option of [
      '<option value="own">Own (Corvana)</option>',
      `<option value="rival:${PIPELOOP}">Rival · PipeLoop</option>`,
      '<option value="community">Community</option>',
      '<option value="third_party" selected="">Third party</option>',
      '<option value="third_party:marketplace">Third party · marketplace</option>',
    ])
      expect(html).toContain(option);
    expect(html).not.toContain('Ignore');
    expect(html).toContain(`name="projectId" value="${P}"`);
    expect(html).toContain(`name="workspaceId" value="${W}"`);
  });

  it('opens on the domain an evidence card’s "Relabel" names, with its class now', async () => {
    withDomains([
      cited('pipeloop.com', { class: 'rival', brand_id: PIPELOOP, classified_by: 'rival_domain' }),
    ]);
    const html = renderToStaticMarkup(await ProjectSetup(props({ relabel: 'pipeloop.com' })));
    expect(html).toMatch(/name="domain"[^>]*value="pipeloop.com"/);
    expect(html).toContain(`<option value="rival:${PIPELOOP}" selected="">Rival · PipeLoop</option>`);
  });

  it('says when no answer cites a website yet, and shows past answers being updated', async () => {
    withDomains(
      [],
      [],
      [
        {
          id: 1,
          workspace_id: W,
          project_id: P,
          needs_llm: false,
          reasons: ['project_domain_labels'],
          requested_at: '2026-12-17T09:00:00Z',
          started_at: null,
          finished_at: null,
          extractions_updated: null,
        },
      ],
    );
    const html = renderToStaticMarkup(await ProjectSetup(props()));
    expect(html).toContain('No answer cites a website yet.');
    expect(html).toContain('Updating past answers with the project’s labels and lists');
    expect(html).not.toContain('Your labels');
  });

  it('tells how many answers the last update changed', async () => {
    withDomains(
      [cited('g2.com')],
      [],
      [
        {
          id: 1,
          workspace_id: W,
          project_id: P,
          needs_llm: false,
          reasons: ['project_domain_labels'],
          requested_at: '2026-12-17T09:00:00Z',
          started_at: '2026-12-17T09:01:00Z',
          finished_at: '2026-12-17T09:01:04Z',
          extractions_updated: 12,
        },
      ],
    );
    const html = renderToStaticMarkup(await ProjectSetup(props()));
    expect(html).toContain('Past answers last updated');
    expect(html).toContain(': 12 answers changed.');
  });

  it('shows thirty cited domains, and the rest behind "Show more"', async () => {
    withDomains(
      Array.from({ length: 34 }, (_, index) => cited(`site${index + 1}.com`, { answers: 40 - index })),
    );
    const html = renderToStaticMarkup(await ProjectSetup(props()));
    expect(html).toContain('Show 4 more cited domains');
    expect(html.match(/>Relabel</g)).toHaveLength(34);
  });
});
