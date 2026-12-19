import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { NO_PLAN, usageRow } from '../workspaces/plan-rows';
import { AUDIT, WORKSPACE } from './rows';

/* Where a workspace opens, and who sees Audits in its navigation (step 10; F8-01, S07-03). */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', () => projects);
vi.mock('../../app/(auth)/actions', () => ({ signOut: vi.fn() }));
vi.mock('../../app/(app)/actions', () => ({ switchWorkspace: vi.fn(), cancelDeletionAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  usePathname: () => `/w/${WORKSPACE}/audits`,
  useSearchParams: () => new URLSearchParams(),
  useSelectedLayoutSegments: () => ['audits'],
}));

const { default: WorkspaceHome } = await import('../../app/(app)/w/[workspaceId]/page');
const { default: WorkspaceLayout } = await import('../../app/(app)/w/[workspaceId]/layout');

const base = `/w/${WORKSPACE}`;
const PROJECT = {
  id: '7a2b3c4d-0000-4000-8000-000000000009',
  name: 'Brindle Pet Foods',
  market: 'IN',
  language: 'en',
  status: 'active',
  domain: 'brindle.in',
  nonBrandedPrompts: 12,
};

let db: FakeDb;

function workspaceOn(type: 'agency' | 'brand', plan: string | null, held: object[] = []) {
  const workspace: WorkspaceSummary = {
    id: WORKSPACE,
    type,
    name: type === 'agency' ? 'Northlight' : 'Brindle Pet Foods',
    status: 'active',
    billingCountry: 'IN',
    planId: plan,
    deletionScheduledFor: null,
    createdAt: '2026-12-01T00:00:00Z',
    role: 'owner',
  };
  access.requireWorkspace.mockResolvedValue({
    user: { id: 'u1', email: 'priya@example.com', name: 'Priya' },
    workspace,
    workspaces: [workspace],
  });
  projects.listProjects.mockResolvedValue(held);
  db.onRpc('plan_usage', {
    data: [plan === null ? NO_PLAN : usageRow(plan, new Date().toISOString())],
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
});

describe('the page a workspace opens on', () => {
  const opensOn = async () => {
    const opened = WorkspaceHome({
      params: Promise.resolve({ workspaceId: WORKSPACE }),
      searchParams: Promise.resolve({}),
    });
    return opened.then(
      () => 'no redirect',
      (error: Error) => error.message.replace(/^redirect:/, ''),
    );
  };

  it('is an agency’s clients, a brand’s project, or the audits of a plan that holds no project', async () => {
    workspaceOn('agency', 'starter', [PROJECT]);
    expect(await opensOn()).toBe(`${base}/projects`);
    workspaceOn('brand', 'brand', [PROJECT]);
    expect(await opensOn()).toBe(`${base}/projects/${PROJECT.id}`);
    workspaceOn('brand', 'free');
    expect(await opensOn()).toBe(`${base}/audits`);
    // A project from a trial stays a Free workspace's own page: its history is readable (S07-02).
    workspaceOn('brand', 'free', [PROJECT]);
    expect(await opensOn()).toBe(`${base}/projects/${PROJECT.id}`);
    workspaceOn('brand', 'trial');
    expect(await opensOn()).toBe(`${base}/projects`);
    workspaceOn('brand', null);
    expect(await opensOn()).toBe(`${base}/projects`);
  });
});

describe('the navigation', () => {
  const links = async () => {
    const html = renderToStaticMarkup(
      await WorkspaceLayout({
        params: Promise.resolve({ workspaceId: WORKSPACE }),
        children: <p>Page</p>,
      }),
    );
    const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
    return [...nav.matchAll(/<a[^>]*href="([^"]+)"[^>]*>.*?<span>([^<]+)<\/span>/g)].map(
      ([, href, label]) => `${label} ${href!.replace(base, '')}`,
    );
  };

  it('shows an agency its clients and audits', async () => {
    workspaceOn('agency', 'starter', [PROJECT]);
    expect((await links()).slice(0, 2)).toEqual(['All clients /projects', 'Audits /audits']);
    // Nothing is asked about audits it may have: an agency always runs them.
    expect(db.queriesOn('audits')).toHaveLength(0);
  });

  it('shows a brand Audits where its plan has them, and the way to a brand not set up yet', async () => {
    workspaceOn('brand', 'trial');
    expect((await links()).slice(0, 2)).toEqual(['Your brand /projects', 'Audits /audits']);
    workspaceOn('brand', 'trial', [PROJECT]);
    expect((await links())[0]).toBe('Audits /audits');
    workspaceOn('brand', 'free');
    expect((await links()).slice(0, 2)).toEqual(['Audits /audits', 'Alerts /alerts']);
  });

  it('keeps Audits on the Brand plan only for the audits run before it', async () => {
    workspaceOn('brand', 'brand', [PROJECT]);
    expect(await links()).not.toContain('Audits /audits');
    db.on('audits', 'select', { data: [{ id: AUDIT }], error: null });
    expect(await links()).toContain('Audits /audits');
  });
});
