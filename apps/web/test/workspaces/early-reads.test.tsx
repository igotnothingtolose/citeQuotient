import { LEGAL_VERSIONS } from '@cq/config/legal';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, type FakeDb } from './fake-db';

/*
 * Pages whose reads start beside the checks of access, with the real checks: nothing a read brings may
 * show before they pass, and a database that refuses the read must not hide what they say
 * (SP-04, SP-05, SP-33).
 */

const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('../../app/(app)/actions', () => ({
  cancelInviteAction: vi.fn(),
  inviteAction: vi.fn(),
  removeMemberAction: vi.fn(),
  resendInviteAction: vi.fn(),
  setRoleAction: vi.fn(),
}));

const { requireWorkspace } = await import('../../lib/workspaces/access');
const { default: TeamPage } = await import('../../app/(app)/w/[workspaceId]/team/page');
const { default: SharePage } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/share/page');
const { PageLoading } = await import('../../app/(app)/shell/page-loading');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000009';
const SECRET = 'priya@northlight.example';
const REFUSED = { data: null, error: { code: '42501', hint: 'not_admin', message: 'refused' } };

let db: FakeDb;
let claims: { sub: string; email: string } | null;

function consented(agreed: boolean) {
  db.on('consents', 'select', {
    data: agreed ? Object.entries(LEGAL_VERSIONS).map(([document, version]) => ({ document, version })) : [],
    error: null,
  });
}

function memberAs(role: string | null) {
  db.on('members', 'select', {
    data: role ? [{ workspace_id: W, role, status: 'active' }] : [],
    error: null,
  });
  db.on('workspaces', 'select', {
    data: role
      ? [
          {
            id: W,
            type: 'agency',
            name: 'Northlight',
            status: 'active',
            billing_country: 'IN',
            plan_id: 'starter',
            deletion_scheduled_for: null,
            created_at: '2026-12-01T00:00:00Z',
          },
        ]
      : [],
    error: null,
  });
}

const team = async (workspaceId = W) =>
  renderToStaticMarkup(
    await TeamPage({ params: Promise.resolve({ workspaceId }), searchParams: Promise.resolve({}) }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  claims = { sub: 'u1', email: 'asha@example.com' };
  server.createClient.mockImplementation(() =>
    Promise.resolve(
      Object.assign(Object.create(db.client as object) as object, {
        auth: { getClaims: () => Promise.resolve({ data: claims && { claims }, error: null }) },
      }),
    ),
  );
  consented(true);
  memberAs('owner');
  // What must not leak: the database hands the team over, whoever asks.
  db.onRpc('list_workspace_members', {
    data: [
      {
        user_id: 'u2',
        email: SECRET,
        full_name: null,
        role: 'owner',
        status: 'active',
        joined_at: '2026-12-01T00:00:00Z',
        last_sign_in_at: null,
      },
    ],
    error: null,
  });
});

describe('the Team page', () => {
  it('shows the team to its Owner', async () => {
    expect(await team()).toContain(SECRET);
  });

  it('tells a Member they have no access, whether the database refuses the team or not', async () => {
    memberAs('member');
    const shown = await team();
    expect(shown).toContain('You don’t have access to this page');
    expect(shown).not.toContain(SECRET);
    db.onRpc('list_workspace_members', REFUSED);
    expect(await team()).toContain('You don’t have access to this page');
  });

  it('is a 404 for an outsider and for a malformed address, not an error', async () => {
    memberAs(null);
    await expect(team()).rejects.toThrow('not-found');
    db.onRpc('list_workspace_members', REFUSED);
    await expect(team()).rejects.toThrow('not-found');
    await expect(team('not-an-id')).rejects.toThrow('not-found');
  });

  it('sends who has not agreed to the terms to the consent page first, outsiders too (SP-33)', async () => {
    consented(false);
    const consent = `redirect:/consent?next=${encodeURIComponent(`/w/${W}/team`)}`;
    await expect(team()).rejects.toThrow(consent);
    memberAs(null);
    db.onRpc('list_workspace_members', REFUSED);
    await expect(team()).rejects.toThrow(consent);
  });

  it('sends who is signed out to sign-in', async () => {
    claims = null;
    await expect(team()).rejects.toThrow('redirect:/sign-in');
  });

  it('still fails loudly when the team cannot be read for its Owner', async () => {
    db.onRpc('list_workspace_members', REFUSED);
    await expect(team()).rejects.toThrow('The team could not be read');
  });
});

describe('a project’s page', () => {
  it('is a 404 when the project is not in the workspace, whatever was read by its id', async () => {
    db.on('projects', 'select', { data: [], error: null });
    db.on('client_links', 'select', { data: [{ id: 'l1', token: 'secret' }], error: null });
    const open = (projectId: string) =>
      SharePage({
        params: Promise.resolve({ workspaceId: W, projectId }),
        searchParams: Promise.resolve({}),
      });
    await expect(open(P)).rejects.toThrow('not-found');
    await expect(open('not-an-id')).rejects.toThrow('not-found');
  });
});

describe('the checks of access', () => {
  it('ask for the workspaces without waiting for the consent', async () => {
    // The answer about the consent comes only once the workspaces were asked for.
    const answer = vi.fn();
    const client = db.client as unknown as { from: (table: string) => unknown };
    server.createClient.mockImplementation(() =>
      Promise.resolve({
        auth: { getClaims: () => Promise.resolve({ data: { claims }, error: null }) },
        from: (table: string) => {
          if (table !== 'consents') {
            answer();
            return client.from(table);
          }
          return {
            select: () => ({
              in: () =>
                vi
                  .waitFor(() => expect(answer).toHaveBeenCalled(), { timeout: 500 })
                  .then(() => ({
                    data: Object.entries(LEGAL_VERSIONS).map(([document, version]) => ({
                      document,
                      version,
                    })),
                    error: null,
                  })),
            }),
          };
        },
      }),
    );
    await expect(requireWorkspace(W, `/w/${W}`)).resolves.toMatchObject({ workspace: { id: W } });
  });
});

describe('the loading screen', () => {
  it('says that it loads, and shows no number and no page’s name (SP-35)', () => {
    const html = renderToStaticMarkup(<PageLoading />);
    expect(html).toContain('role="status"');
    expect(html.replace(/<[^>]+>/g, '')).toBe('Loading…');
  });
});
