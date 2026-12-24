import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BrandAliasRow,
  BrandRow,
  CitedDomainRow,
  DomainLabelRow,
  ExtractionRecomputeRow,
  RivalDomainRow,
} from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from './fake-db';

/*
 * Project setup as the server renders it: the names of the client and its rivals with their rules
 * (step 08, F2-03; step 11, F4-07, F4-09, F4-12), and the Domain labels card (step 09 section 4.6,
 * F3-14): every cited domain with its class and why, the project's labels, the relabel form, and
 * whether past answers are being classified again.
 */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ requireProject: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', () => projects);
vi.mock('../../app/(app)/actions', () => ({
  addRivalAction: vi.fn(),
  addRivalSiteAction: vi.fn(),
  aliasAction: vi.fn(),
  domainLabelAction: vi.fn(),
  factAction: vi.fn(),
  fileNameCheckAction: vi.fn(),
  fileSiteCheckAction: vi.fn(),
  readSetupAction: vi.fn(),
  removeBrandAction: vi.fn(),
  removeRivalSiteAction: vi.fn(),
}));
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

type Brand = Pick<BrandRow, 'id' | 'name' | 'role' | 'parent_brand_id' | 'source'>;
const brand = (id: string, name: string, role: Brand['role'], overrides: Partial<Brand> = {}): Brand => ({
  id,
  name,
  role,
  parent_brand_id: null,
  source: 'user',
  ...overrides,
});

const alias = (brandId: string, name: string, overrides: Partial<BrandAliasRow> = {}) => ({
  id: `alias of ${name}`,
  brand_id: brandId,
  alias: name,
  match_case: false,
  context_words: [],
  script: 'latin',
  ...overrides,
});

function withBrands(
  brands: readonly Brand[],
  aliases: readonly ReturnType<typeof alias>[] = [],
  sites: readonly Pick<RivalDomainRow, 'id' | 'brand_id' | 'domain' | 'product_path'>[] = [],
) {
  db.on('brands', 'select', { data: brands, error: null });
  db.on('brand_aliases', 'select', { data: aliases, error: null });
  db.on('rival_domains', 'select', { data: sites, error: null });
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
  withBrands([brand(CLIENT, 'Corvana', 'client'), brand(PIPELOOP, 'PipeLoop', 'rival')]);
  db.on('project_domains', 'select', {
    data: [{ domain: 'corvana.com', final_domain: null, is_primary: true }],
    error: null,
  });
  withDomains([]);
});

const textOf = (html: string): string =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ');
/** One card's markup, from its id to the next card. */
const card = (html: string, id: string): string => {
  const start = html.indexOf(`id="${id}"`);
  const next = html.indexOf('class="card"', start);
  return html.slice(start, next === -1 ? undefined : next);
};

describe('the Aliases card (step 08; F2-03, F4-12)', () => {
  it('lists the client’s names with their rules, and asks for the rules of an everyday word', async () => {
    withBrands(
      [brand(CLIENT, 'Plum', 'client')],
      [
        alias(CLIENT, 'Plum', { context_words: ['skincare', 'serum'] }),
        alias(CLIENT, 'Plum Goodness'),
        alias(CLIENT, 'प्लम', { script: 'devanagari' }),
      ],
    );
    const html = card(renderToStaticMarkup(await ProjectSetup(props())), 'aliases');
    const text = textOf(html);
    expect(text).toContain('Plum Brand name, counted only near “skincare” or “serum”');
    // The brand's own name always counts, so only the others can be removed.
    expect(html).not.toContain('aria-label="Remove “Plum”"');
    expect(html).toContain('aria-label="Remove “Plum Goodness”"');
    expect(html).toContain('<span lang="hi" class="dev"><b>प्लम</b></span>');
    expect(text).toContain('It is also an everyday word');
    expect(text).toContain('Without one of them nearby, the name is not counted.');
    expect(text).not.toContain('Products of');
  });

  it('lists the client’s products kept apart, to edit or remove them (section 4.5)', async () => {
    withBrands([
      brand(CLIENT, 'Corvana', 'client'),
      brand('b3', 'Corvana Desk', 'client', { parent_brand_id: CLIENT }),
      brand(PIPELOOP, 'PipeLoop', 'rival'),
      brand('b2', 'PipeLoop Desk', 'rival', { parent_brand_id: PIPELOOP }),
    ]);
    const html = renderToStaticMarkup(await ProjectSetup(props()));
    expect(textOf(card(html, 'aliases'))).toContain(
      'Products of Corvana, counted as brands of their own Corvana Desk Kept apart Edit Corvana Desk Corvana Desk',
    );
    // Each card lists its own brands' products only.
    expect(card(html, 'aliases')).not.toContain('PipeLoop Desk');
    expect(card(html, 'rivals')).not.toContain('Corvana Desk');
  });
});

describe('the Rivals card (step 11; F4-07, F4-09, F4-12)', () => {
  const rivals = async () => card(renderToStaticMarkup(await ProjectSetup(props())), 'rivals');

  it('lists each rival with its names and websites, and its products under it', async () => {
    withBrands(
      [
        brand(CLIENT, 'Corvana', 'client'),
        brand('b1', 'Briskly', 'rival'),
        brand(PIPELOOP, 'PipeLoop', 'rival'),
        brand('b2', 'PipeLoop Desk', 'rival', { parent_brand_id: PIPELOOP }),
      ],
      [alias(PIPELOOP, 'Pipe Loop'), alias(PIPELOOP, 'PipeLoop CRM')],
      [{ id: 's1', brand_id: PIPELOOP, domain: 'pipeloop.com', product_path: '/crm' }],
    );
    const text = textOf(await rivals());
    expect(text).toContain('Rivals Up to 5 per project, each with its own aliases.');
    expect(text).toContain('Briskly No website yet Edit Briskly Briskly');
    expect(text).toContain(
      'PipeLoop pipeloop.com · product page /crm Edit PipeLoop PipeLoop · Pipe Loop · PipeLoop CRM',
    );
    expect(text).toContain('PipeLoop Desk Kept apart Edit PipeLoop Desk PipeLoop Desk');
    expect(text).toContain(
      'Rivals are checked like your domain. Paths become product pages; social profiles are rejected.',
    );
    expect(text).toContain('History is recomputed from stored answers.');
  });

  it('takes a new rival by its website until there are five, imported ones aside', async () => {
    const five = Array.from({ length: 5 }, (_, index) => brand(`b${index}`, `Rival ${index}`, 'rival'));
    withBrands([brand(CLIENT, 'Corvana', 'client'), ...five.slice(1)]);
    expect(await rivals()).toContain('aria-label="New rival’s website"');

    withBrands([
      brand(CLIENT, 'Corvana', 'client'),
      ...five,
      brand('zoho', 'Zoho', 'rival', { source: 'import' }),
    ]);
    const html = await rivals();
    expect(html).not.toContain('aria-label="New rival’s website"');
    expect(textOf(html)).toContain('Projects track up to 5 rivals. Remove one to add another.');
    expect(textOf(html)).toContain('1 rival came with imported data and does not count toward the 5.');

    withBrands([
      brand(CLIENT, 'Corvana', 'client'),
      ...five.map((rival) => ({ ...rival, source: 'import' as const })),
    ]);
    expect(await rivals()).toContain('aria-label="New rival’s website"');
  });

  it('says there is no rival yet, and that one added later has its history', async () => {
    withBrands([brand(CLIENT, 'Corvana', 'client')]);
    expect(textOf(await rivals())).toContain(
      'No rivals yet. Answers are still read for every brand they name, so a rival added later has its history.',
    );
    // No website is asked for without a rival.
    expect(db.queriesOn('rival_domains')).toHaveLength(0);
  });

  it('says when past answers are being read again', async () => {
    withDomains(
      [],
      [],
      [
        {
          id: 1,
          workspace_id: W,
          project_id: P,
          needs_llm: false,
          reasons: ['brands'],
          requested_at: '2026-12-17T09:00:00Z',
          started_at: null,
          finished_at: null,
          extractions_updated: null,
        },
      ],
    );
    expect(textOf(await rivals())).toContain(
      'History is recomputed from stored answers, which is happening now.',
    );
  });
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

describe('the Facts sheet (step 14; F7-04, section 4.7)', () => {
  const fact = (id: string, over: object = {}) => ({
    id,
    field: 'plan',
    value: 'Starter plan: ₹799 a month',
    source: 'website',
    source_url: 'https://corvana.com/pricing',
    confirmed_at: '2026-11-18T09:00:00Z',
    ...over,
  });
  const facts = async () => card(renderToStaticMarkup(await ProjectSetup(props())), 'facts');

  it('lists what the client says about itself, each line to change or remove, and takes new ones', async () => {
    db.on('facts', 'select', {
      data: [
        fact('f1'),
        fact('f2', {
          field: 'location',
          value: 'Pune',
          source: 'user',
          source_url: null,
          confirmed_at: null,
        }),
      ],
      error: null,
    });
    const html = await facts();
    const text = textOf(html);
    expect(text).toContain(
      'Wrong-fact alerts compare answers with these. Pre-filled from the site, confirmed by you.',
    );
    expect(html).toContain('aria-label="Plan: Starter plan: ₹799 a month"');
    expect(html).toContain('value="Starter plan: ₹799 a month"');
    expect(html).toContain('aria-label="Remove “Starter plan: ₹799 a month”"');
    expect(text).toContain('From corvana.com/pricing, confirmed 18 Nov');
    expect(text).toContain('Written by your team');
    expect(text).toContain('Out-of-date facts trigger false alerts, so update them when prices change.');
    // Nothing to save until something is typed.
    expect(html).not.toContain('>Save<');
    expect(html).not.toContain('>Confirm<');
    expect(html).toContain('<option value="price">Price</option>');
  });

  it('asks to confirm a line read from the site that nobody has looked at: it is not used yet', async () => {
    db.on('facts', 'select', { data: [fact('f1', { confirmed_at: null })], error: null });
    const html = await facts();
    expect(textOf(html)).toContain('Not confirmed, so no answer is held against it yet');
    expect(html).toContain('>Confirm<');
  });

  it('says what an empty sheet means', async () => {
    expect(textOf(await facts())).toContain(
      'Nothing is written down yet, so no answer can be called wrong. Prices and plan names matter most.',
    );
  });
});
