import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, filterValue, type FakeDb } from './fake-db';

/* The settings page, as the server renders it: the workspace's details and its log. */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../app/(app)/actions', () => ({
  cancelDeletionAction: vi.fn(),
  requestDeletionAction: vi.fn(),
}));

const { default: SettingsPage } = await import('../../app/(app)/w/[workspaceId]/settings/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';

let db: FakeDb;
async function settings(role: WorkspaceSummary['role']): Promise<string> {
  access.requireWorkspace.mockResolvedValue({
    workspace: {
      id: W,
      type: 'agency',
      name: 'Northlight',
      status: 'active',
      billingCountry: 'IN',
      planId: 'starter',
      deletionScheduledFor: null,
      createdAt: '2026-12-01T00:00:00Z',
      role,
    } satisfies WorkspaceSummary,
  });
  db.onRpc('list_workspace_members', { data: [], error: null });
  return renderToStaticMarkup(
    await SettingsPage({ params: Promise.resolve({ workspaceId: W }), searchParams: Promise.resolve({}) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
});

describe('Settings', () => {
  it('shows the workspace’s details and its log, and leaves the branding to its own page (F6-01)', async () => {
    const html = await settings('owner');
    expect(html).toContain('Agency: client projects');
    expect(html).toContain('Audit log');
    expect(html).toContain('No entries yet.');
    expect(html).not.toContain('branding');
  });

  it('tells the Owner what a deletion stops at once, what it deletes and what stays (SP-33)', async () => {
    const html = await settings('owner');
    expect(html).toContain('Delete Northlight?');
    expect(html).toContain('Tracking, audits, reports and alerts stop today');
    expect(html).toContain('a paid plan is not renewed');
    expect(html).toContain('Only our invoices to you and the audit log are kept.');
    expect(html).toContain('you can download a copy of your data on the billing page');
  });

  it('names the client a change was made for', async () => {
    const project = '6f1c2a3b-0000-4000-8000-0000000000c1';
    db.on('projects', 'select', {
      data: [{ id: project, brand_name: 'Corvana CRM', market: 'IN', language: 'en', status: 'active' }],
      error: null,
    });
    db.on('audit_log', 'select', {
      data: [
        {
          id: 1,
          actor_id: null,
          action: 'view.link_issued',
          entity_id: project,
          details: {},
          created_at: '2026-12-24T09:00:00Z',
        },
      ],
      error: null,
    });
    expect(await settings('owner')).toContain('created the client view link of Corvana CRM');
  });

  it('names the client of a report, which the log knows by the report’s id alone', async () => {
    const project = '6f1c2a3b-0000-4000-8000-0000000000c1';
    const report = '6f1c2a3b-0000-4000-8000-0000000000e1';
    db.on('projects', 'select', {
      data: [{ id: project, brand_name: 'Corvana CRM', market: 'IN', language: 'en', status: 'active' }],
      error: null,
    });
    const log = (id: number, action: string, entity: string, details: Record<string, unknown>) => ({
      id,
      actor_id: null,
      action,
      entity_id: entity,
      details,
      created_at: '2026-12-24T09:00:00Z',
    });
    db.on('audit_log', 'select', {
      data: [
        log(3, 'report.approved', report, { kind: 'monthly', from: '2026-11-01' }),
        log(2, 'report.requested', report, { kind: 'monthly', from: '2026-11-01' }),
        log(1, 'report.recipient_added', project, { email: 'meera@corvana.example' }),
      ],
      error: null,
    });
    db.on('client_reports', 'select', { data: [{ id: report, project_id: project }], error: null });
    const html = await settings('owner');
    expect(html).toContain('approved “November 2026 report” of Corvana CRM');
    expect(html).toContain('asked for “November 2026 report” of Corvana CRM');
    expect(html).toContain('added meera@corvana.example to the reports of Corvana CRM');
    // Asked for once, by the reports alone.
    const [read, ...more] = db.queriesOn('client_reports', 'select');
    expect(filterValue(read!, 'in', 'id')).toEqual([report]);
    expect(more).toHaveLength(0);
  });

  it('keeps the log and the deletion from a Member', async () => {
    const html = await settings('member');
    expect(html).toContain('Only the workspace’s Owner can delete it.');
    expect(html).not.toContain('Audit log');
    expect(db.queriesOn('audit_log', 'select')).toHaveLength(0);
  });
});
