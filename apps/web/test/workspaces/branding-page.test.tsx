import { SAMPLE_SENDER } from '@cq/reports/sample';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { brandingValues, type BrandingValues } from '../../lib/workspaces/branding-rules';
import { fakeDb, type FakeDb } from './fake-db';
import { usageRow } from './plan-rows';

/* The Branding page (step 13; F6-01, F1-13), as the server renders it. */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
const visited = vi.hoisted(() => ({ host: 'app.example' }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ host: visited.host, 'x-forwarded-proto': 'https' })),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('../../app/(app)/actions', () => ({ saveBrandingAction: vi.fn() }));

const { default: BrandingPage } = await import('../../app/(app)/w/[workspaceId]/branding/page');
const { BrandingForm } = await import('../../app/(app)/w/[workspaceId]/branding/branding-form');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const member = (role: string, email: string) => ({
  user_id: `6f1c2a3b-0000-4000-8000-00000000000${role.length}`,
  role,
  email,
  full_name: null,
  joined_at: '2026-12-01T00:00:00Z',
  last_active_at: null,
});

let db: FakeDb;
async function branding(overrides: Partial<WorkspaceSummary> = {}, plan = 'starter'): Promise<string> {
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
  db.onRpc('list_workspace_members', {
    data: [member('admin', 'aditi@northlight.example'), member('owner', 'priya@northlight.example')],
    error: null,
  });
  db.onRpc('plan_usage', { data: [usageRow(plan, '2026-12-01T00:00:00Z')], error: null });
  const page = await BrandingPage({
    params: Promise.resolve({ workspaceId: W }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(page).replace(/&#x27;/g, "'");
}

beforeEach(() => {
  vi.clearAllMocks();
  visited.host = 'app.example';
  vi.stubEnv('EMAIL_FROM', 'Product <hello@mail.example>');
  vi.stubEnv('RESEND_API_KEY', 're_test');
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
});

describe('the Branding page (F6-01)', () => {
  it('shows what is set, on a report’s header and on the email that brings it', async () => {
    db.on('workspace_branding', 'select', { data: [SAMPLE_SENDER], error: null });
    const html = await branding();
    expect(html).toContain(
      'Every report, audit, PDF and client view link carries Northlight Digital’s name, mark, colour and call to action, and ours appears nowhere.',
    );
    expect(html).toContain('value="Northlight Digital"');
    expect(html).toContain('value="hello@northlight.example"');
    expect(html).toContain('Readable as text and on buttons.');
    expect(html).toContain('Reports live at app.example/r/northlight-digital.');
    // The report's own parts, in its colour, with its call to action.
    expect(html).toContain('Monthly AI visibility report · Corvana CRM');
    expect(html).toContain('Share of voice rose from 11% to 14% in November');
    expect(html).toContain('Northlight Digital is glad to go through it with you: hello@northlight.example.');
    expect(html).toContain('href="https://northlight.example/call"');
    // The email: whose name it comes from, at which address, and where an answer goes.
    expect(html).toContain(
      'Northlight Digital</b> &lt;reports@mail.example&gt; · Reply-to: hello@northlight',
    );
    expect(html).toContain('Your November AI visibility report for Corvana CRM');
    expect(html).toContain(
      'Hi Meera, your November report is ready. Share of voice rose from 11% to 14% in November, a real change.',
    );
  });

  it('says where our name can still be read: in our own web address (F6-15, S13-21)', async () => {
    visited.host = 'app.citequotient.com';
    const html = await branding();
    expect(html).toContain('call to action, and ours appears only in the web address.');
    expect(html).toContain('Reports live at app.citequotient.com/r/northlight.');
  });

  it('sends answers to the Owner until a reply-to is set, and leaves the address out where no email goes', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('RESEND_API_KEY', '');
    const html = await branding();
    expect(html).toContain('Northlight</b> · Reply-to: priya@northlight.example');
    expect(html).toContain('Northlight is glad to go through it with you: priya@northlight.example.');
    expect(html).not.toContain('reports@');
  });

  it('is for the Owner and Admins of an agency', async () => {
    expect(await branding({ role: 'admin' })).toContain('Save branding');
    const asMember = await branding({ role: 'member' });
    expect(asMember).toContain('Only the workspace’s Owner and Admins set its branding.');
    expect(asMember).not.toContain('Save branding');
    expect(db.queriesOn('workspace_branding', 'select')).toHaveLength(1);
    // A brand workspace reports to its own team.
    await expect(branding({ type: 'brand' }, 'brand')).rejects.toThrow('not found');
  });

  it('says when the plan still puts our branding on reports', async () => {
    const html = await branding({}, 'trial');
    expect(html).toContain('Reports carry our branding on your current plan (14-day trial).');
    expect(html).toContain('Save branding');
  });
});

describe('the branding form', () => {
  const form = (start: Partial<BrandingValues>) =>
    renderToStaticMarkup(
      <BrandingForm
        workspaceId={W}
        workspaceName="Northlight"
        ownerEmail="priya@northlight.example"
        address="reports@mail.example"
        host="app.example"
        sample={{ client: 'Corvana CRM', eyebrow: 'E', headline: 'H', email: { subject: 'S', text: 'T' } }}
        start={{ ...brandingValues(null), ...start }}
      />,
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
    const html = form({ logo, accent: '#ffd400', senderName: 'Northlight reports' });
    expect(html).toContain(`<img src="${logo}" alt="Northlight"/>`);
    expect(html).toContain('>Remove<');
    expect(html).toContain('Reports use a darker shade of it.');
    expect(html).not.toContain('--p-acc:#ffd400');
    expect(html).toContain('value="#ffd400"');
    expect(html).toContain('>Northlight reports</b>');
  });
});
