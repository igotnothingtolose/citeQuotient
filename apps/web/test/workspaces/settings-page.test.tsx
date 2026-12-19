import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from './fake-db';
import { usageRow } from './plan-rows';

/* Report branding on the settings page (step 10; F1-13), as the server renders it. */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../app/(app)/actions', () => ({
  cancelDeletionAction: vi.fn(),
  requestDeletionAction: vi.fn(),
  saveBrandingAction: vi.fn(),
}));

const { default: SettingsPage } = await import('../../app/(app)/w/[workspaceId]/settings/page');
const { BrandingForm } = await import('../../app/(app)/w/[workspaceId]/settings/branding-form');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const EMPTY = { displayName: '', accent: '', logo: '', footer: '', ctaLabel: '', ctaUrl: '' };

let db: FakeDb;
async function settings(overrides: Partial<WorkspaceSummary> = {}, plan = 'starter'): Promise<string> {
  const workspace: WorkspaceSummary = {
    id: W,
    type: 'agency',
    name: 'Northlight',
    status: 'active',
    billingCountry: 'IN',
    planId: plan,
    deletionScheduledFor: null,
    createdAt: '2026-12-01T00:00:00Z',
    role: 'owner',
    ...overrides,
  };
  access.requireWorkspace.mockResolvedValue({ workspace });
  db.onRpc('list_workspace_members', { data: [], error: null });
  db.onRpc('plan_usage', { data: [usageRow(plan, '2026-12-01T00:00:00Z')], error: null });
  // The page's own part for the branding is a component that waits for its data.
  const page = await SettingsPage({
    params: Promise.resolve({ workspaceId: W }),
    searchParams: Promise.resolve({}),
  });
  const { prerender } = await import('react-dom/static');
  const { prelude } = await prerender(page);
  return new Response(prelude).text();
}

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
});

describe('report branding in Settings', () => {
  it('shows an agency’s Owner the form with what is set, and how a report will look', async () => {
    db.on('workspace_branding', 'select', {
      data: [
        {
          display_name: 'Northlight Digital',
          accent: '#3a49b8',
          logo: null,
          footer: 'Northlight Digital · Bengaluru',
          cta_label: 'Book a call',
          cta_url: 'https://northlight.example/call',
        },
      ],
      error: null,
    });
    const html = await settings();
    expect(html).toContain('id="branding"');
    expect(html).toContain('carry Northlight Digital’s name, mark, colour and call to action');
    expect(html).toContain('value="Northlight Digital"');
    expect(html).toContain('href="https://northlight.example/call"');
    expect(html).toContain('--p-acc:#3a49b8');
    expect(html).toContain('Readable as text and on buttons.');
    expect(html).toContain('Northlight Digital tracks your questions every week');
  });

  it('lets a Member see who sets it, and shows a brand workspace none of it', async () => {
    const member = await settings({ role: 'member' });
    expect(member).toContain('The workspace’s Owner and Admins set it.');
    expect(member).not.toContain('Save branding');
    expect(await settings({ type: 'brand' }, 'brand')).not.toContain('Report branding');
  });

  it('says when the plan still puts our branding on reports', async () => {
    const html = await settings({}, 'trial');
    expect(html).toContain('Reports carry our branding on your current plan (14-day trial).');
    expect(html).toContain('Save branding');
  });
});

describe('the branding form', () => {
  const form = (start: Partial<typeof EMPTY>) =>
    renderToStaticMarkup(
      <BrandingForm workspaceId={W} workspaceName="Northlight" start={{ ...EMPTY, ...start }} />,
    );

  it('previews the workspace’s own name and a readable colour until anything is set', () => {
    const html = form({});
    expect(html).toContain('<span>Northlight</span>');
    expect(html).toContain('--p-acc:#3a49b8');
    expect(html).toContain('Using the default mark.');
    expect(html).not.toContain('>Remove<');
    expect(html).not.toContain('CiteQuotient');
  });

  it('shows the logo in place of the name, and a pale colour as reports darken it', () => {
    const logo = 'data:image/png;base64,iVBORw0KGgo=';
    const html = form({ logo, accent: '#ffd400' });
    expect(html).toContain(`<img src="${logo}" alt="Northlight"/>`);
    expect(html).toContain('>Remove<');
    expect(html).toContain('Reports use a darker shade of it.');
    expect(html).not.toContain('--p-acc:#ffd400');
    expect(html).toContain('value="#ffd400"');
  });
});
