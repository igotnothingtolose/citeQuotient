import { openToken, sealToken } from '@cq/slack';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  channelsResponse,
  connectUrl,
  disconnect,
  finishConnection,
  slackApp,
  type SlackReturn,
} from '../../lib/alerts/slack';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { PRIYA, W } from './rows';

/*
 * A workspace's connection to its own Slack (step 14 section 4.4; F7-06, SP-30), with Slack played by a
 * function. The tokens, teams and channels are made up.
 */

const KEY = Buffer.alloc(32, 7).toString('base64');
const APP = { clientId: '1234.5678', clientSecret: 'client-secret', key: KEY };
const TOKEN = 'the-new-token';
const ORIGIN = 'https://app.example.com';
const OTHER = '6f1c2a3b-0000-4000-8000-000000000009';

/** Slack: an answer for each of its methods, and what it was asked. */
function slack(answers: Record<string, unknown> = {}) {
  const asked: { readonly method: string; readonly init: RequestInit }[] = [];
  const answer = (url: string, init: RequestInit): Promise<Response> => {
    const method = new URL(url).pathname.replace('/api/', '');
    asked.push({ method, init });
    const given = answers[method] ?? { ok: true };
    if (given instanceof Error) return Promise.reject(given);
    return Promise.resolve(given instanceof Response ? given.clone() : Response.json(given));
  };
  return { asked, options: { fetch: answer as typeof fetch } };
}
const GRANTED = {
  ok: true,
  scope: 'chat:write,chat:write.public,channels:read,groups:read',
  token_type: 'bot',
  access_token: TOKEN,
  bot_user_id: 'U0BOT',
  team: { id: 'T0NORTH', name: 'Northlight' },
  is_enterprise_install: false,
};

/** Somebody with this role in the workspace. */
function somebody(role: 'owner' | 'admin' | 'member'): FakeDb {
  const db = fakeDb();
  db.on('members', 'select', { data: [{ workspace_id: W, role, status: 'active' }], error: null });
  db.on('workspaces', 'select', { data: [{ id: W, type: 'agency', name: 'Northlight' }], error: null });
  return db;
}

let logged: string[];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((...words: unknown[]) => {
    logged.push(words.join(' '));
  });
});
afterEach(() => vi.restoreAllMocks());

describe('our Slack app', () => {
  it('is set up with all three of its variables', () => {
    const env = {
      SLACK_CLIENT_ID: ' 1234.5678 ',
      SLACK_CLIENT_SECRET: 'client-secret',
      TOKEN_ENCRYPTION_KEY: KEY,
    } as unknown as NodeJS.ProcessEnv;
    expect(slackApp(env)).toEqual(APP);
    for (const missing of Object.keys(env)) expect(slackApp({ ...env, [missing]: '' })).toBeNull();
  });

  it('sends people to Slack with the address they come back to', () => {
    const url = new URL(connectUrl(APP, ORIGIN, 'a-state'));
    expect(url.origin + url.pathname).toBe('https://slack.com/oauth/v2/authorize');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example.com/slack/callback');
    expect(url.searchParams.get('state')).toBe('a-state');
    expect(url.href).not.toContain('client-secret');
  });
});

describe('coming back from Slack', () => {
  const back = (over: Partial<SlackReturn> = {}): SlackReturn => ({
    workspaceId: W,
    begun: true,
    error: null,
    code: 'a-code',
    origin: ORIGIN,
    ...over,
  });
  const finish = (
    db: FakeDb,
    answers: Record<string, unknown> = { 'oauth.v2.access': GRANTED },
    over: Partial<SlackReturn> = {},
  ) => {
    const played = slack(answers);
    return finishConnection({ supabase: db.client, userId: PRIYA }, APP, back(over), played.options).then(
      (outcome) => ({ outcome, methods: played.asked.map(({ method }) => method), asked: played.asked }),
    );
  };

  it('keeps the token encrypted, for this workspace alone', async () => {
    for (const role of ['owner', 'admin'] as const) {
      const db = somebody(role);
      const { outcome, methods, asked } = await finish(db);
      expect(outcome).toBe('connected');
      expect(methods).toEqual(['oauth.v2.access']);
      // The same address as on the way there, or Slack refuses the code.
      expect(Object.fromEntries(new URLSearchParams(asked[0]!.init.body as string))).toEqual({
        code: 'a-code',
        redirect_uri: 'https://app.example.com/slack/callback',
      });
      const [saved] = db.rpcCalls;
      const { p_token_box: box, ...rest } = saved!.args as Record<string, string>;
      expect(saved!.name).toBe('save_slack_connection');
      expect(rest).toEqual({
        p_workspace_id: W,
        p_team_id: 'T0NORTH',
        p_team_name: 'Northlight',
        p_bot_user_id: 'U0BOT',
      });
      expect(box).not.toContain(TOKEN);
      expect(openToken(box!, W, KEY)).toBe(TOKEN);
      expect(openToken(box!, OTHER, KEY)).toBeNull();
    }
    expect(logged).toEqual([]);
  });

  it('gives up the token of a Slack it replaces', async () => {
    const db = somebody('owner');
    db.onRpc('save_slack_connection', { data: sealToken('the-old-token', W, KEY), error: null });
    const { outcome, methods, asked } = await finish(db);
    expect(outcome).toBe('connected');
    expect(methods).toEqual(['oauth.v2.access', 'auth.revoke']);
    expect(new Headers(asked[1]!.init.headers).get('authorization')).toBe('Bearer the-old-token');
    // The new connection stands when Slack does not confirm the end of the old one.
    const again = await finish(db, { 'oauth.v2.access': GRANTED, 'auth.revoke': new Error('away') });
    expect(again.outcome).toBe('connected');
    expect(logged).toEqual(['The token of a replaced Slack connection was not given up']);
  });

  it('asks Slack for nothing unless this browser began it and somebody who may said yes', async () => {
    const owner = somebody('owner');
    expect((await finish(owner, {}, { begun: false })).outcome).toBe('expired');
    expect((await finish(owner, {}, { error: 'access_denied', code: null })).outcome).toBe('declined');
    expect((await finish(owner, {}, { error: 'access_denied' })).outcome).toBe('declined');
    expect((await finish(owner, {}, { code: null })).outcome).toBe('declined');
    const member = await finish(somebody('member'));
    const stranger = await finish(owner, undefined, { workspaceId: OTHER });
    for (const { outcome, methods } of [member, stranger]) {
      expect(outcome).toBe('refused');
      expect(methods).toEqual([]);
    }
    expect(owner.rpcCalls).toEqual([]);
    const { client } = owner;
    expect(await finishConnection({ supabase: client, userId: PRIYA }, null, back())).toBe('failed');
  });

  it('says what went wrong at Slack', async () => {
    const cases: readonly (readonly [unknown, string, boolean])[] = [
      [{ ok: false, error: 'invalid_code' }, 'expired', false],
      [{ ok: false, error: 'code_expired' }, 'expired', false],
      [{ ...GRANTED, is_enterprise_install: true }, 'organisation', false],
      [{ ok: false, error: 'cannot_install_an_org_installed_app' }, 'organisation', false],
      [new Error('no route'), 'busy', false],
      [new Response('', { status: 503 }), 'busy', false],
      // Ours to put right, so it is logged.
      [{ ok: false, error: 'bad_client_secret' }, 'failed', true],
      [{ ...GRANTED, scope: 'chat:write' }, 'failed', true],
    ];
    for (const [answer, expected, ours] of cases) {
      logged = [];
      const db = somebody('admin');
      expect((await finish(db, { 'oauth.v2.access': answer })).outcome).toBe(expected);
      expect(db.rpcCalls).toEqual([]);
      expect(logged).toHaveLength(ours ? 1 : 0);
    }
  });

  it('logs a refusal in Slack’s word alone, whatever the address holds', async () => {
    const { outcome } = await finish(somebody('owner'), {}, { error: 'bad\nword <b>&%', code: null });
    expect(outcome).toBe('failed');
    expect(logged).toEqual(['Slack refused the connection: badwordb']);
  });

  it('keeps a token alive that it could not save: another workspace of ours may use the same one', async () => {
    const db = somebody('owner');
    db.onRpc('save_slack_connection', { data: null, error: { code: '57014', message: 'timeout' } });
    const failed = await finish(db);
    expect(failed.outcome).toBe('failed');
    expect(failed.methods).toEqual(['oauth.v2.access']);
    expect(logged.join()).not.toContain(TOKEN);
    // No longer an Admin by the time Slack answered.
    db.onRpc('save_slack_connection', {
      data: null,
      error: { code: '42501', hint: 'not_admin', message: 'Only the Owner and Admins can connect Slack' },
    });
    expect((await finish(db)).outcome).toBe('refused');
  });
});

describe('disconnecting', () => {
  it('forgets the connection, and gives our access up in Slack', async () => {
    const db = fakeDb();
    db.onRpc('remove_slack_connection', { data: sealToken(TOKEN, W, KEY), error: null });
    const { asked, options } = slack();
    expect(await disconnect(db.client, APP, W, options)).toEqual({ ok: true, outcome: 'disconnected' });
    expect(db.rpcCalls).toEqual([{ name: 'remove_slack_connection', args: { p_workspace_id: W } }]);
    expect(asked.map(({ method }) => method)).toEqual(['auth.revoke']);
    expect(new Headers(asked[0]!.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('leaves the token alone that another workspace of ours still uses, or that is gone already', async () => {
    const { asked, options } = slack();
    expect(await disconnect(fakeDb().client, APP, W, options)).toEqual({ ok: true, outcome: 'disconnected' });
    expect(asked).toEqual([]);
    // Slack had taken it back before.
    const db = fakeDb();
    db.onRpc('remove_slack_connection', { data: sealToken(TOKEN, W, KEY), error: null });
    const revoked = slack({ 'auth.revoke': { ok: false, error: 'token_revoked' } });
    expect(await disconnect(db.client, APP, W, revoked.options)).toMatchObject({ outcome: 'disconnected' });
  });

  it('says so when Slack did not confirm it', async () => {
    const db = fakeDb();
    db.onRpc('remove_slack_connection', { data: sealToken(TOKEN, W, KEY), error: null });
    const away = slack({ 'auth.revoke': new Error('no route') });
    expect(await disconnect(db.client, APP, W, away.options)).toEqual({ ok: true, outcome: 'left' });
    // Without the key it was sealed with there is nothing to give up.
    const { asked, options } = slack();
    const otherKey = { ...APP, key: Buffer.alloc(32, 8).toString('base64') };
    expect(await disconnect(db.client, otherKey, W, options)).toMatchObject({ outcome: 'left' });
    expect(await disconnect(db.client, null, W, options)).toMatchObject({ outcome: 'left' });
    expect(asked).toEqual([]);
  });

  it('is for the Owner and the Admins', async () => {
    const db = fakeDb();
    db.onRpc('remove_slack_connection', {
      data: null,
      error: { code: '42501', hint: 'not_admin', message: 'Only the Owner and Admins can disconnect Slack' },
    });
    expect(await disconnect(db.client, APP, W)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.notAdmin });
  });
});

describe('the channels to choose from', () => {
  const CHANNELS = {
    'conversations.list': {
      ok: true,
      channels: [
        { id: 'C0SEO', name: 'seo-team', is_private: true },
        { id: 'C0CORV', name: 'client-corvana', is_private: false },
      ],
    },
  };
  async function ask(
    db: FakeDb,
    answers: Record<string, unknown> = CHANNELS,
    over: {
      readonly userId?: string | null;
      readonly workspace?: string;
      readonly app?: typeof APP | null;
    } = {},
  ) {
    const { asked, options } = slack(answers);
    const { userId = PRIYA, workspace = W, app = APP } = over;
    const response = await channelsResponse({ supabase: db.client, userId }, workspace, app, options);
    return { status: response.status, body: (await response.json()) as unknown, response, asked };
  }
  const connected = (role: 'owner' | 'admin' | 'member' = 'admin'): FakeDb => {
    const db = somebody(role);
    db.onRpc('slack_token_box', { data: sealToken(TOKEN, W, KEY), error: null });
    return db;
  };

  it('lists what our app can post in, by name, and nothing of the token', async () => {
    const { status, body, response } = await ask(connected());
    expect(status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(body).toEqual({
      channels: [
        { id: 'C0CORV', name: 'client-corvana', isPrivate: false },
        { id: 'C0SEO', name: 'seo-team', isPrivate: true },
      ],
      complete: true,
    });
  });

  it('answers the Owner and the Admins of the workspace alone', async () => {
    expect((await ask(connected(), CHANNELS, { userId: null })).status).toBe(401);
    expect((await ask(connected(), CHANNELS, { workspace: OTHER })).status).toBe(404);
    const member = connected('member');
    const { status, asked } = await ask(member);
    expect(status).toBe(403);
    expect(asked).toEqual([]);
    expect(member.rpcCalls).toEqual([]);
  });

  it('says why there is no list', async () => {
    expect(await ask(somebody('owner'))).toMatchObject({
      status: 409,
      body: { message: 'Slack is not connected. Connect it to choose a channel.' },
    });
    const unreadable = { message: 'We could not use our access to your Slack. Connect it again.' };
    expect(await ask(connected(), CHANNELS, { app: null })).toMatchObject({ status: 409, body: unreadable });
    const otherKey = { ...APP, key: Buffer.alloc(32, 8).toString('base64') };
    expect(await ask(connected(), CHANNELS, { app: otherKey })).toMatchObject({ body: unreadable });
    expect(
      await ask(connected(), { 'conversations.list': { ok: false, error: 'account_inactive' } }),
    ).toMatchObject({
      status: 409,
      body: { message: 'Slack gave no channels: our app was removed from your Slack. Connect it again.' },
    });
    expect(await ask(connected(), { 'conversations.list': new Error('no route') })).toMatchObject({
      status: 502,
      body: { message: 'Slack gave no channels just now. Try again in a few minutes.' },
    });
    expect(logged).toEqual([]);
    const broken = somebody('owner');
    broken.onRpc('slack_token_box', { data: null, error: { code: '57014', message: 'timeout' } });
    expect(await ask(broken)).toMatchObject({ status: 500, body: { error: 'unavailable' } });
  });
});
