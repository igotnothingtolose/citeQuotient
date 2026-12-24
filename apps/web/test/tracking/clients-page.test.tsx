import { storedMetricValue, type MetricRow } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import type { ProjectSummary } from '../../lib/workspaces/projects';
import { DROP, LEDGERLY } from '../alerts/rows';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { usageRow } from '../workspaces/plan-rows';
import { CORVANA, LAST_WEEK, corvanaTiles, rate, row } from './rows';
import { table } from './table';

/*
 * The agency's home and the client switcher (step 08 sections 4.7 and 5; F2-15, F2-16), rendered
 * as the server renders them.
 */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ listProjects: vi.fn() }));
const navigation = vi.hoisted(() => ({
  search: new URLSearchParams(),
  pathname: '/',
  segments: [] as string[],
}));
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
  useSearchParams: () => navigation.search,
  usePathname: () => navigation.pathname,
  useSelectedLayoutSegments: () => navigation.segments,
}));
// The shell's forms post to server actions; the switcher test only renders it.
vi.mock('../../app/(auth)/actions', () => ({ signOut: vi.fn() }));
vi.mock('../../app/(app)/actions', () => ({ switchWorkspace: vi.fn() }));

const { default: AllClients } = await import('../../app/(app)/w/[workspaceId]/projects/page');
const { ClientMenu } = await import('../../app/(app)/shell/client-menu');
const { Shell } = await import('../../app/(app)/shell/shell');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const HALVORA = '0d0d0d0d-0000-4000-8000-000000000001';
const BRINDLE = '0d0d0d0d-0000-4000-8000-000000000002';
const QUILLMARK = '0d0d0d0d-0000-4000-8000-000000000003';
const NEWCO = '0d0d0d0d-0000-4000-8000-000000000004';
const P = {
  corvana: '7a2b3c4d-0000-4000-8000-000000000001',
  halvora: '7a2b3c4d-0000-4000-8000-000000000002',
  brindle: '7a2b3c4d-0000-4000-8000-000000000003',
  quillmark: '7a2b3c4d-0000-4000-8000-000000000004',
  newco: '7a2b3c4d-0000-4000-8000-000000000005',
};

const agency: WorkspaceSummary = {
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

const summary = (id: string, name: string, domain: string, nonBranded: number): ProjectSummary => ({
  id,
  name,
  market: 'IN',
  language: 'en',
  status: 'active',
  domain,
  activePrompts: nonBranded + 3,
  nonBrandedPrompts: nonBranded,
});

const steady = (brand: string) => [
  row('mention_rate', rate(100, 240, { verdict: 'within_normal_swing' }), { brand_id: brand }),
  row('mention_rate', rate(98, 240), { brand_id: brand, week: LAST_WEEK }),
];

const stored = (project: string, rows: readonly MetricRow[]) =>
  rows.map((each) => ({
    computed_at: '2026-12-02T00:00:00Z',
    ...storedMetricValue({ workspace_id: W, project_id: project }, each),
  }));

let db: FakeDb;
beforeEach(() => {
  vi.clearAllMocks();
  navigation.search = new URLSearchParams();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  access.requireWorkspace.mockResolvedValue({
    user: { id: 'u1', email: 'priya@northlight.example', name: 'Priya Shah' },
    workspace: agency,
    workspaces: [agency],
  });
  projects.listProjects.mockResolvedValue([
    summary(P.brindle, 'Brindle Pet Foods', 'brindle.in', 20),
    summary(P.corvana, 'Corvana CRM', 'corvana.com', 25),
    summary(P.halvora, 'Halvora Skincare', 'halvora.com', 30),
    summary(P.newco, 'Newco', 'newco.in', 26),
    summary(P.quillmark, 'Quillmark Legal', 'quillmark.in', 10),
  ]);
  db.on('brands', 'select', {
    data: [
      { id: CORVANA, name: 'Corvana', role: 'client', project_id: P.corvana },
      { id: HALVORA, name: 'Halvora', role: 'client', project_id: P.halvora },
      { id: BRINDLE, name: 'Brindle', role: 'client', project_id: P.brindle },
      { id: QUILLMARK, name: 'Quillmark', role: 'client', project_id: P.quillmark },
      { id: NEWCO, name: 'Newco', role: 'client', project_id: P.newco },
    ],
    error: null,
  });
  db.onRpc('plan_usage', {
    data: [usageRow('starter', '2026-12-01T00:00:00Z', { prompts_used: 120, prompts_limit: 150 })],
    error: null,
  });
  db.on(
    'metric_values',
    'select',
    table(
      [
        ...stored(P.corvana, corvanaTiles()),
        ...stored(P.halvora, [
          row('mention_rate', rate(77, 360, { verdict: 'real_change' }), { brand_id: HALVORA }),
          row('mention_rate', rate(120, 360), { brand_id: HALVORA, week: LAST_WEEK }),
        ]),
        ...stored(P.brindle, steady(BRINDLE)),
        ...stored(P.quillmark, steady(QUILLMARK)),
      ].map((each, index) => ({ id: index + 1, ...each })),
    ),
  );
});

const params = { params: Promise.resolve({ workspaceId: W }), searchParams: Promise.resolve({}) };

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;|\u00a0/g, ' ')
    .replace(/\s+/g, ' ');

describe('all clients (F2-16, section 5)', () => {
  it('lists Northlight’s clients real drops first, with prompts, the change needed and warnings', async () => {
    const html = renderToStaticMarkup(await AllClients(params));
    const page = text(html);
    const order = ['Halvora Skincare', 'Corvana CRM', 'Brindle Pet Foods', 'Quillmark Legal', 'Newco'].map(
      (name) => html.indexOf(`<b>${name}</b>`),
    );
    expect(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1]!))).toBe(true);
    expect(page).toContain('30 non-branded prompts · real past 10.4 pts');
    expect(page).toContain('25 non-branded prompts · real past 11.4 pts');
    expect(page).toContain('Add prompts: only 20');
    expect(page).toContain('Add prompts: only 10');
    expect(page).toContain('21.4% down 11.9 points: real change Real change');
    expect(page).toContain(
      '38.1% Runs: 35.7% to 39.8% up 7.3 points: within normal swing Within normal swing',
    );
    expect(page).toContain('Real drops this week 1 Listed first below');
    expect(page).toContain('Below 25 prompts 2');
    expect(page).toContain('120 of 150 prompts in use');
    // A client before its first check shows when it comes, not zeros (SP-35).
    expect(page).toContain('Newco newco.in · India 26 non-branded prompts First check');
    // Every row opens that client's overview (F2-16).
    expect(html).toContain(`class="rowlink" href="/w/${W}/projects/${P.halvora}"`);
    expect(page).toContain('How a change counts as real');
    expect(page).toContain('25 300 11.4 pts');
    for (const query of db.queriesOn('metric_values'))
      expect(query.filters).toContainEqual(['eq', 'grain', 'week']);
  });

  it('puts the newest open alerts beside the table, each leading to the inbox (S08-09)', async () => {
    const attention = async () => {
      const html = renderToStaticMarkup(await AllClients(params));
      const from = html.indexOf('Needs attention');
      return html.slice(from, html.indexOf('</section>', from));
    };
    // Off for everybody: nobody can say that all is clear (S14-20).
    expect(text(await attention())).toContain('Alerts are not on yet The rules already look at every check.');
    db.onRpc('client_alerts_on', { data: true, error: null });
    expect(text(await attention())).toContain('Open alerts across clients All clear No open alerts.');

    const open = [
      { ...DROP, project_id: P.corvana },
      { ...LEDGERLY, project_id: P.halvora },
    ];
    db.on('alerts', 'select', (query) => ({
      // The counts ask for the projects alone, the card for the alerts themselves.
      data: query.columns === 'project_id' ? open.map(({ project_id }) => ({ project_id })) : open,
      error: null,
    }));
    const html = await attention();
    expect(text(html)).toContain(
      'Share-of-voice drop · Corvana CRM Corvana CRM · Google AI Mode: share of voice fell from 18% to 9% this week.',
    );
    expect(text(html)).toContain('New rival · Halvora Skincare Halvora Skincare: a new brand, Ledgerly,');
    expect(html.match(new RegExp(`<a class="kcard" href="/w/${W}/alerts">`, 'g'))).toHaveLength(2);
    expect(text(html)).not.toContain('See all');
    for (const query of db.queriesOn('alerts')) expect(filterValue(query, 'eq', 'workspace_id')).toBe(W);
  });

  it('sends a brand workspace to its one project', async () => {
    const brand = { ...agency, type: 'brand' as const };
    access.requireWorkspace.mockResolvedValue({ user: { id: 'u1' }, workspace: brand, workspaces: [brand] });
    projects.listProjects.mockResolvedValue([summary(P.corvana, 'Corvana CRM', 'corvana.com', 25)]);
    await expect(AllClients(params)).rejects.toThrow(`redirect:/w/${W}/projects/${P.corvana}`);
  });
});

describe('the client switcher (F2-15)', () => {
  const menu = () =>
    renderToStaticMarkup(
      <ClientMenu
        base={`/w/${W}`}
        current={P.corvana}
        projects={[
          {
            id: P.corvana,
            name: 'Corvana CRM',
            detail: 'corvana.com · India',
            colour: '#000',
            initials: 'CC',
          },
          {
            id: P.halvora,
            name: 'Halvora Skincare',
            detail: 'halvora.com · India',
            colour: '#000',
            initials: 'HS',
          },
        ]}
      />,
    );

  it('opens another client’s overview with the same filters and dates, the prompt left behind', () => {
    navigation.search = new URLSearchParams(
      `week=2026-11-30&engine=gemini&intent=price&prompt=${P.corvana}&weeks=26`,
    );
    const html = menu();
    expect(html).toContain(
      `href="/w/${W}/projects/${P.halvora}?week=2026-11-30&amp;engine=gemini&amp;intent=price&amp;weeks=26"`,
    );
    expect(html).not.toContain('prompt=');
    expect(html).toContain('placeholder="Search clients"');
    expect(html).toContain(`href="/w/${W}/projects"`);
  });

  it('carries nothing when there is nothing to carry', () => {
    expect(menu()).toContain(`href="/w/${W}/projects/${P.halvora}"`);
  });
});

describe('the shell’s client switcher (F2-15, section 4.7)', () => {
  const shell = (type: 'agency' | 'brand', openFixes = 0, admin = false, openAlerts?: number) => {
    navigation.search = new URLSearchParams('week=2026-11-30&engine=gemini');
    navigation.segments = ['projects', P.corvana];
    navigation.pathname = `/w/${W}/projects/${P.corvana}`;
    const workspace = {
      id: W,
      name: type === 'agency' ? 'Northlight Digital' : 'Brindle Pet Foods',
      type,
      roleLabel: 'Member',
      colour: '#000',
      initials: 'ND',
    };
    return renderToStaticMarkup(
      <Shell
        workspace={workspace}
        workspaces={[workspace]}
        projects={[
          {
            id: P.corvana,
            name: 'Corvana CRM',
            detail: 'corvana.com · India',
            colour: '#000',
            initials: 'CC',
            openFixes,
          },
          {
            id: P.halvora,
            name: 'Halvora Skincare',
            detail: 'halvora.in · India',
            colour: '#000',
            initials: 'HS',
          },
        ]}
        canManageTeam={admin}
        openAlerts={openAlerts}
        canManageBilling={false}
        showAudits
        me={{ name: 'Priya', email: 'priya@example.com', colour: '#000', initials: 'P' }}
      >
        <p>Page</p>
      </Shell>,
    );
  };

  it('gives an agency the switcher, carrying the filters and dates to the next client', () => {
    const html = shell('agency');
    expect(html).toContain('popoverTarget="client-menu"');
    expect(html).toContain('id="client-menu"');
    expect(html).toContain(`href="/w/${W}/projects/${P.halvora}?week=2026-11-30&amp;engine=gemini"`);
  });

  it('counts the open fixes of the client shown beside “Fix list”, and nothing when none are (F5-09)', () => {
    const fixes = (html: string) => new RegExp(`<a [^>]*/projects/${P.corvana}/fixes".*?</a>`).exec(html)![0];
    expect(fixes(shell('agency', 2))).toContain(
      '<span>Fix list</span><span class="count num">2<span class="sr"> open</span></span>',
    );
    expect(fixes(shell('agency'))).not.toContain('count');
  });

  it('counts the open alerts in the menu and on the bell, for an agency and a brand (F7-11)', () => {
    const [menu, bell] = [
      new RegExp(`<a [^>]*href="/w/${W}/alerts"[^>]*>(?:(?!</a>).)*<span>Alerts</span>.*?</a>`),
      new RegExp(`<a [^>]*href="/w/${W}/alerts"[^>]*class="iconbtn".*?</a>|<a class="iconbtn"[^>]*>.*?</a>`),
    ].map((pattern) => (html: string) => pattern.exec(html)![0]) as [
      (html: string) => string,
      (html: string) => string,
    ];
    for (const type of ['agency', 'brand'] as const) {
      const some = shell(type, 0, false, 3);
      expect(menu(some)).toContain('<span class="count num">3<span class="sr"> open</span></span>');
      expect(bell(some)).toContain('aria-label="Alerts, 3 open"');
      expect(bell(some)).toContain('<span class="badge num">3</span>');
    }
    expect(bell(shell('agency', 0, false, 140))).toContain('<span class="badge num">99+</span>');
    const none = shell('agency');
    expect(menu(none)).not.toContain('count');
    expect(bell(none)).toContain('aria-label="Alerts"');
    expect(bell(none)).not.toContain('badge');
  });

  it('offers Branding to an agency’s Owner and Admins only (F6-01)', () => {
    const link = `href="/w/${W}/branding"`;
    expect(shell('agency', 0, true)).toContain(link);
    expect(shell('agency')).not.toContain(link);
    expect(shell('brand', 0, true)).not.toContain(link);
  });

  it('gives a brand workspace none: its one project is always its own brand', () => {
    const html = shell('brand');
    expect(html).not.toContain('client-menu');
    expect(html).not.toContain('All clients');
    expect(html).toContain('<span class="switch static">');
  });
});
