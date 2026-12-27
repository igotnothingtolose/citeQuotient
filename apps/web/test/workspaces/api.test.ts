import { describe, expect, it, vi } from 'vitest';
import { billingResponse, membersResponse } from '../../lib/workspaces/api';
import { fakeDb, type FakeDb } from './fake-db';

const WS = '6f1c2a3b-0000-4000-8000-000000000001';
const OTHER = '6f1c2a3b-0000-4000-8000-000000000009';

/** A caller who belongs to WS with `role`. */
function callerWith(role: 'owner' | 'admin' | 'member'): {
  db: FakeDb;
  caller: { supabase: FakeDb['client']; userId: string };
} {
  const db = fakeDb();
  db.on('members', 'select', { data: [{ workspace_id: WS, role, status: 'active' }], error: null });
  db.on('workspaces', 'select', {
    data: [
      {
        id: WS,
        type: 'agency',
        name: 'Northlight',
        status: 'active',
        billing_country: 'IN',
        plan_id: null,
        deletion_scheduled_for: null,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    error: null,
  });
  db.onRpc('list_workspace_members', {
    data: [
      {
        user_id: 'u1',
        email: 'priya@northlight.test',
        full_name: 'Priya',
        role: 'owner',
        status: 'active',
        joined_at: '2026-12-01T00:00:00Z',
        last_sign_in_at: null,
      },
    ],
    error: null,
  });
  return { db, caller: { supabase: db.client, userId: 'u1' } };
}

async function read(response: Response) {
  return {
    status: response.status,
    cache: response.headers.get('cache-control'),
    body: (await response.json()) as unknown,
  };
}

describe('the Team and Billing API (step 03 testing instruction 3)', () => {
  it('answers 401 without a session, for both', async () => {
    const db = fakeDb();
    for (const respond of [membersResponse, billingResponse]) {
      expect(await read(await respond({ supabase: db.client, userId: null }, WS))).toEqual({
        status: 401,
        cache: 'private, no-store',
        body: { error: 'not_signed_in' },
      });
    }
    expect(db.queries).toEqual([]);
  });

  it("answers 404 alike for someone else's workspace, a made-up one and a malformed id", async () => {
    const { caller } = callerWith('owner');
    for (const id of [OTHER, 'not-a-uuid']) {
      expect((await membersResponse(caller, id)).status).toBe(404);
      expect((await billingResponse(caller, id)).status).toBe(404);
    }
  });

  it('refuses Members the team and everyone but the Owner billing, with 403', async () => {
    expect((await membersResponse(callerWith('member').caller, WS)).status).toBe(403);
    expect((await billingResponse(callerWith('member').caller, WS)).status).toBe(403);
    expect((await billingResponse(callerWith('admin').caller, WS)).status).toBe(403);
  });

  it('gives Owners and Admins the team, without invite tokens or their hashes', async () => {
    for (const role of ['owner', 'admin'] as const) {
      const { db, caller } = callerWith(role);
      db.on('invites', 'select', {
        data: [
          {
            id: 'i1',
            email: 'kabir@northlight.test',
            role: 'member',
            expires_at: '2026-12-22T00:00:00Z',
            created_at: '2026-12-15T00:00:00Z',
            invited_by: 'u1',
          },
        ],
        error: null,
      });
      const result = await read(await membersResponse(caller, WS));
      expect(result.status).toBe(200);
      expect(result.cache).toBe('private, no-store');
      expect(result.body).toEqual({
        workspace: { id: WS, name: 'Northlight' },
        members: [
          {
            user_id: 'u1',
            email: 'priya@northlight.test',
            name: 'Priya',
            role: 'owner',
            status: 'active',
            joined_at: '2026-12-01T00:00:00Z',
            last_sign_in_at: null,
          },
        ],
        invites: [
          {
            id: 'i1',
            email: 'kabir@northlight.test',
            role: 'member',
            sent_at: '2026-12-15T00:00:00Z',
            expires_at: '2026-12-22T00:00:00Z',
          },
        ],
      });
      expect(JSON.stringify(result.body)).not.toContain('token');
    }
  });

  it("gives the Owner the workspace's billing summary, with its plan and invoices (step 15)", async () => {
    const { db, caller } = callerWith('owner');
    const invoice = {
      id: '1c2d3e4f-0000-4000-8000-000000000001',
      number: 'INV/2026-27/0142',
      issued_on: '2026-11-21',
      currency: 'INR',
      total_minor: 1_179_882,
    };
    db.on('invoices', 'select', { data: [invoice], error: null });
    const result = await read(await billingResponse(caller, WS));
    expect(result).toEqual({
      status: 200,
      cache: 'private, no-store',
      body: {
        workspace: { id: WS, name: 'Northlight' },
        billing_country: 'IN',
        plan: null,
        status: 'active',
        deletion_scheduled_for: null,
        subscription: null,
        invoices: [invoice],
      },
    });
    for (const table of ['subscriptions', 'invoices'])
      expect(db.queriesOn(table, 'select')[0]?.filters).toContainEqual(['eq', 'workspace_id', WS]);
  });

  it('answers 500, without detail, when the database cannot', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const db = fakeDb();
    db.on('members', 'select', { data: null, error: { message: 'connection refused' } });
    const result = await read(await membersResponse({ supabase: db.client, userId: 'u1' }, WS));
    expect(result).toEqual({ status: 500, cache: 'private, no-store', body: { error: 'unavailable' } });
  });
});
