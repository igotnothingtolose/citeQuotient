import { describe, expect, it } from 'vitest';
import { fetchMyWorkspaces, homePath, type WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, filterValue } from './fake-db';

const A = '6f1c2a3b-0000-4000-8000-000000000001';
const B = '6f1c2a3b-0000-4000-8000-000000000002';
const C = '6f1c2a3b-0000-4000-8000-000000000003';

const workspace = (id: string): WorkspaceSummary => ({
  id,
  type: 'agency',
  name: id,
  status: 'active',
  billingCountry: 'IN',
  planId: null,
  deletionScheduledFor: null,
  createdAt: '2026-12-01T00:00:00Z',
  role: 'member',
});

describe('fetchMyWorkspaces (SP-03, SP-05)', () => {
  it('lists the workspaces the person is an active member of, with their role, as row-level security shows them', async () => {
    const db = fakeDb();
    db.on('members', 'select', {
      data: [
        { workspace_id: A, role: 'owner', status: 'active' },
        { workspace_id: B, role: 'admin', status: 'suspended' },
      ],
      error: null,
    });
    db.on('workspaces', 'select', {
      data: [A, B, C].map((id) => ({
        id,
        type: 'agency',
        name: `Workspace ${id.slice(-1)}`,
        status: 'active',
        billing_country: 'GB',
        plan_id: null,
        deletion_scheduled_for: null,
        created_at: '2026-12-01T00:00:00Z',
      })),
      error: null,
    });
    const workspaces = await fetchMyWorkspaces(db.client, 'u1');
    expect(workspaces).toEqual([
      {
        id: A,
        type: 'agency',
        name: 'Workspace 1',
        status: 'active',
        billingCountry: 'GB',
        planId: null,
        deletionScheduledFor: null,
        createdAt: '2026-12-01T00:00:00Z',
        role: 'owner',
      },
    ]);
    expect(filterValue(db.queriesOn('members')[0]!, 'eq', 'user_id')).toBe('u1');
  });

  it('fails loudly rather than show an empty list when the database cannot answer', async () => {
    const db = fakeDb();
    db.on('members', 'select', { data: null, error: { message: 'down' } });
    await expect(fetchMyWorkspaces(db.client, 'u1')).rejects.toThrow('Could not read memberships');
  });
});

describe('homePath', () => {
  it('opens the remembered workspace while it is still theirs, else their first, else the Workspace step', () => {
    expect(homePath([workspace(A), workspace(B)], B)).toBe(`/w/${B}`);
    expect(homePath([workspace(A), workspace(B)], C)).toBe(`/w/${A}`);
    expect(homePath([workspace(A)], null)).toBe(`/w/${A}`);
    expect(homePath([], A)).toBe('/workspaces/new');
  });
});
