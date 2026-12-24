import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from './fake-db';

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

  it('keeps the log and the deletion from a Member', async () => {
    const html = await settings('member');
    expect(html).toContain('Only the workspace’s Owner can delete it.');
    expect(html).not.toContain('Audit log');
    expect(db.queriesOn('audit_log', 'select')).toHaveLength(0);
  });
});
