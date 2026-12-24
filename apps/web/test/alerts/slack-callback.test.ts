import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { CORVANA, PRIYA, W } from './rows';

/*
 * The way to Slack and back (step 14 section 4.4; F7-06, SP-30): the cookie that ties an attempt to one
 * browser, and the route that Slack sends people to.
 */

interface Stored {
  value: string;
  options?: Record<string, unknown>;
}
const jar = vi.hoisted(() => new Map<string, Stored>());
const session = vi.hoisted(() => ({ getSessionUser: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const stored = jar.get(name);
        return stored ? { name, value: stored.value } : undefined;
      },
      set: (name: string, value: string, options?: Record<string, unknown>) => {
        jar.set(name, { value, options });
      },
      delete: ({ name, path }: { name: string; path: string }) => {
        // A browser forgets a cookie only by the path it was given with.
        if (jar.get(name)?.options?.path === path) jar.delete(name);
      },
    }),
}));
vi.mock('../../lib/auth/session', () => session);
vi.mock('../../lib/supabase/server', () => server);

const { beginAttempt, endAttempt, readAttempt } = await import('../../lib/alerts/slack-state');
const { GET } = await import('../../app/slack/callback/route');

let db: FakeDb;
const slack = vi.fn<typeof fetch>();
beforeEach(() => {
  jar.clear();
  vi.unstubAllEnvs();
  vi.stubEnv('SLACK_CLIENT_ID', '1234.5678');
  vi.stubEnv('SLACK_CLIENT_SECRET', 'client-secret');
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
  slack.mockReset().mockImplementation(() =>
    Promise.resolve(
      Response.json({
        ok: true,
        scope: 'chat:write,chat:write.public,channels:read,groups:read',
        token_type: 'bot',
        access_token: 'the-token',
        bot_user_id: 'U0BOT',
        team: { id: 'T0NORTH', name: 'Northlight' },
      }),
    ),
  );
  vi.stubGlobal('fetch', slack);
  db = fakeDb();
  db.on('members', 'select', { data: [{ workspace_id: W, role: 'admin', status: 'active' }], error: null });
  db.on('workspaces', 'select', { data: [{ id: W, type: 'agency', name: 'Northlight' }], error: null });
  server.createClient.mockResolvedValue(db.client);
  session.getSessionUser.mockResolvedValue({ id: PRIYA, email: 'priya@northlight.example', name: 'Priya' });
});

/** Slack sends the browser back to the address it opened the app at. */
async function comeBack(query: Record<string, string>) {
  const url = `https://app.example.com/slack/callback?${new URLSearchParams(query).toString()}`;
  const response = await GET(new NextRequest(url, { headers: { host: 'app.example.com' } }));
  expect(response.status).toBe(307);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return new URL(response.headers.get('location')!);
}
const settings = (slack: string, project: string | null = CORVANA) =>
  `https://app.example.com/w/${W}/alerts?tab=rules${project ? `&project=${project}` : ''}&slack=${slack}`;

describe('an attempt to connect Slack', () => {
  it('is remembered by one browser for as long as Slack’s code lasts, for the way back alone', async () => {
    const state = await beginAttempt({ workspaceId: W, projectId: CORVANA });
    expect(jar.get('cq-slack')).toEqual({
      value: state,
      options: { httpOnly: true, sameSite: 'lax', secure: false, path: '/slack', maxAge: 600 },
    });
    // 256 bits that nobody can guess, and then what it is for.
    expect(state).toMatch(/^[\w-]{43}\./);
    expect(readAttempt(state)).toEqual({ workspaceId: W, projectId: CORVANA });
    const other = await beginAttempt({ workspaceId: W, projectId: null });
    expect(other.slice(0, 43)).not.toBe(state.slice(0, 43));
    expect(readAttempt(other)).toEqual({ workspaceId: W, projectId: null });
  });

  it('ends once, and only as itself', async () => {
    const state = await beginAttempt({ workspaceId: W, projectId: null });
    expect(await endAttempt(`${state}x`)).toBe(false);
    expect(await endAttempt(state)).toBe(true);
    expect(await endAttempt(state)).toBe(false);
  });

  it('is not read from what is none of ours', () => {
    const secret = 'a'.repeat(43);
    for (const state of [
      null,
      '',
      W,
      `${secret}.not-an-id`,
      `${secret}.${W}.x`,
      `short.${W}`,
      `${secret}.${W}/x`,
    ])
      expect(readAttempt(state)).toBeNull();
  });
});

describe('the way back from Slack', () => {
  it('connects, and leads to the settings the person came from', async () => {
    const state = await beginAttempt({ workspaceId: W, projectId: CORVANA });
    expect((await comeBack({ code: 'a-code', state })).href).toBe(settings('connected'));
    expect(db.rpcCalls.map(({ name }) => name)).toEqual(['save_slack_connection']);
    const [, init] = slack.mock.calls[0]!;
    expect(new URLSearchParams(init!.body as string).get('redirect_uri')).toBe(
      'https://app.example.com/slack/callback',
    );
    // The same address opened again connects nothing.
    expect((await comeBack({ code: 'a-code', state })).href).toBe(settings('expired'));
    expect(slack).toHaveBeenCalledTimes(1);
  });

  it('connects nothing that this browser did not begin', async () => {
    const state = await beginAttempt({ workspaceId: W, projectId: null });
    const forged = `${'b'.repeat(43)}.${W}`;
    expect((await comeBack({ code: 'their-code', state: forged })).href).toBe(settings('expired', null));
    expect(slack).not.toHaveBeenCalled();
    // The attempt that is under way is still good.
    expect((await comeBack({ code: 'a-code', state })).href).toBe(settings('connected', null));
  });

  it('says so when the person declined', async () => {
    const state = await beginAttempt({ workspaceId: W, projectId: CORVANA });
    expect((await comeBack({ error: 'access_denied', state })).href).toBe(settings('declined'));
    expect(slack).not.toHaveBeenCalled();
  });

  it('goes home without anything of ours in the address', async () => {
    expect((await comeBack({ code: 'a-code' })).href).toBe('https://app.example.com/');
    expect((await comeBack({ code: 'a-code', state: 'x' })).href).toBe('https://app.example.com/');
    expect(slack).not.toHaveBeenCalled();
  });

  it('has somebody whose session has ended sign in first, and come back', async () => {
    session.getSessionUser.mockResolvedValue(null);
    const state = await beginAttempt({ workspaceId: W, projectId: CORVANA });
    const target = await comeBack({ code: 'a-code', state });
    expect(target.pathname).toBe('/sign-in');
    const next = new URL(target.searchParams.get('next')!, 'https://app.example.com');
    expect(next.pathname).toBe('/slack/callback');
    expect(Object.fromEntries(next.searchParams)).toEqual({ code: 'a-code', state });
    expect(jar.has('cq-slack')).toBe(true);
    expect(slack).not.toHaveBeenCalled();
  });

  it('leads back to the settings when our own side fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.on('members', 'select', { data: null, error: { message: 'connection lost' } });
    const state = await beginAttempt({ workspaceId: W, projectId: CORVANA });
    expect((await comeBack({ code: 'a-code', state })).href).toBe(settings('failed'));
    expect(error).toHaveBeenCalledWith(
      'Connecting Slack failed:',
      'Could not read memberships: connection lost',
    );
    error.mockRestore();
  });
});
