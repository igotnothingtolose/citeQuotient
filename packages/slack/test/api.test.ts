import { describe, expect, it } from 'vitest';
import {
  MAX_CHANNEL_PAGES,
  SLACK_SCOPES,
  authorizeUrl,
  checkToken,
  exchangeCode,
  listChannels,
  postMessage,
  revokeToken,
} from '../src/api';
import { failureKind, failureWords } from '../src/failures';

// The calls to Slack's Web API (F7-06, SP-30), each answered as docs.slack.dev shows it. The tokens, teams
// and channels are made up.

const TOKEN = 'a-bot-token';
const APP = { clientId: '1234.5678', clientSecret: 'client-secret' };
const REDIRECT = 'https://app.example.com/slack/callback';

interface Asked {
  readonly url: URL;
  readonly init: RequestInit;
}

/** Answers for Slack, one after another: a body, a whole response, or an error thrown. */
function slack(...answers: unknown[]) {
  const asked: Asked[] = [];
  const answer = (url: string, init: RequestInit): Promise<Response> => {
    asked.push({ url: new URL(url), init });
    const next = answers[Math.min(asked.length, answers.length) - 1];
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next instanceof Response ? next.clone() : Response.json(next));
  };
  return { asked, options: { fetch: answer as typeof fetch } };
}
const headersOf = ({ init }: Asked) => new Headers(init.headers);

describe('connecting a workspace', () => {
  it('sends the browser to Slack with what the app asks for, and no more', () => {
    const url = new URL(authorizeUrl({ clientId: APP.clientId, redirectUri: REDIRECT, state: 's1' }));
    expect(url.origin + url.pathname).toBe('https://slack.com/oauth/v2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '1234.5678',
      scope: 'chat:write,chat:write.public,channels:read,groups:read',
      redirect_uri: REDIRECT,
      state: 's1',
    });
    // It posts and lists channels: it can read no message, and act for no person.
    expect(SLACK_SCOPES.join()).not.toMatch(/history|users|files|admin/);
  });

  const GRANTED = {
    ok: true,
    app_id: 'A0APP',
    authed_user: { id: 'U0PRIYA' },
    scope: 'groups:read,channels:read,chat:write,chat:write.public',
    token_type: 'bot',
    access_token: TOKEN,
    bot_user_id: 'U0BOT',
    team: { id: 'T0NORTH', name: 'Northlight' },
    enterprise: null,
    is_enterprise_install: false,
  };
  const exchange = (answer: unknown) => {
    const { asked, options } = slack(answer);
    return exchangeCode(APP, { code: 'c1', redirectUri: REDIRECT }, options).then((result) => ({
      result,
      asked,
    }));
  };

  it('trades the code for the bot’s token', async () => {
    const { result, asked } = await exchange(GRANTED);
    expect(result).toEqual({
      ok: true,
      installation: { team: { id: 'T0NORTH', name: 'Northlight' }, botUserId: 'U0BOT', token: TOKEN },
    });
    const [request] = asked as [Asked];
    expect(request.url.href).toBe('https://slack.com/api/oauth.v2.access');
    expect(request.init.method).toBe('POST');
    // The secret travels in the header, never in an address.
    expect(headersOf(request).get('authorization')).toBe(
      `Basic ${Buffer.from('1234.5678:client-secret').toString('base64')}`,
    );
    expect(Object.fromEntries(new URLSearchParams(request.init.body as string))).toEqual({
      code: 'c1',
      redirect_uri: REDIRECT,
    });
  });

  it('keeps no connection that could not post, or that belongs to no one workspace', async () => {
    expect((await exchange({ ok: false, error: 'code_expired' })).result).toMatchObject({
      ok: false,
      error: 'code_expired',
    });
    for (const [answer, error] of [
      [{ ...GRANTED, scope: 'channels:read' }, 'missing_scope'],
      [{ ...GRANTED, team: null, is_enterprise_install: true }, 'enterprise_install'],
      [{ ...GRANTED, access_token: undefined }, 'unreadable_answer'],
      [{ ...GRANTED, token_type: 'user' }, 'unreadable_answer'],
    ] as const)
      expect((await exchange(answer)).result).toMatchObject({ ok: false, error });
  });
});

describe('the token', () => {
  it('is checked, and given up', async () => {
    const { asked, options } = slack({ ok: true, revoked: true });
    expect(await checkToken(TOKEN, options)).toEqual({ ok: true });
    expect(await revokeToken(TOKEN, options)).toEqual({ ok: true });
    expect(asked.map(({ url }) => url.pathname)).toEqual(['/api/auth.test', '/api/auth.revoke']);
    for (const request of asked) expect(headersOf(request).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('that Slack no longer knows is as good as given up; one that Slack could not be asked about is not', async () => {
    expect(await revokeToken(TOKEN, slack({ ok: false, error: 'token_revoked' }).options)).toEqual({
      ok: true,
    });
    expect(await revokeToken(TOKEN, slack(new Error('no route')).options)).toEqual({
      ok: false,
      kind: 'later',
      error: 'unreachable',
      waitMs: null,
    });
    expect(await checkToken(TOKEN, slack({ ok: false, error: 'account_inactive' }).options)).toMatchObject({
      kind: 'connection',
    });
  });
});

describe('the channels to pick from', () => {
  const channel = (id: string, name: string, over: object = {}) => ({
    id,
    name,
    is_private: false,
    is_archived: false,
    ...over,
  });

  it('are read page by page and listed by name', async () => {
    const { asked, options } = slack(
      {
        ok: true,
        channels: [channel('C2', 'general'), channel('C1', 'client-corvana')],
        response_metadata: { next_cursor: 'dGVhbTpDMQ==' },
      },
      {
        ok: true,
        channels: [
          channel('G1', 'alerts-internal', { is_private: true }),
          channel('C9', 'old', { is_archived: true }),
        ],
        response_metadata: { next_cursor: '' },
      },
    );
    expect(await listChannels(TOKEN, options)).toEqual({
      ok: true,
      complete: true,
      channels: [
        { id: 'G1', name: 'alerts-internal', isPrivate: true },
        { id: 'C1', name: 'client-corvana', isPrivate: false },
        { id: 'C2', name: 'general', isPrivate: false },
      ],
    });
    expect(asked).toHaveLength(2);
    expect(Object.fromEntries(asked[0]!.url.searchParams)).toEqual({
      types: 'public_channel,private_channel',
      exclude_archived: 'true',
      limit: '200',
    });
    expect(asked[1]!.url.searchParams.get('cursor')).toBe('dGVhbTpDMQ==');
    // The token is in a header, never in an address that a proxy could log.
    for (const { url } of asked) expect(url.href).not.toContain(TOKEN);
  });

  it('say so when a Slack has more than we read', async () => {
    const { asked, options } = slack({
      ok: true,
      channels: [channel('C1', 'general')],
      response_metadata: { next_cursor: 'again' },
    });
    expect(await listChannels(TOKEN, options)).toMatchObject({ ok: true, complete: false });
    expect(asked).toHaveLength(MAX_CHANNEL_PAGES);
  });

  it('are not half listed when Slack stops answering', async () => {
    const { options } = slack(
      { ok: true, channels: [channel('C1', 'general')], response_metadata: { next_cursor: 'more' } },
      new Response('', { status: 429, headers: { 'retry-after': '30' } }),
    );
    expect(await listChannels(TOKEN, options)).toEqual({
      ok: false,
      kind: 'later',
      error: 'ratelimited',
      waitMs: 30_000,
    });
  });
});

describe('posting a message', () => {
  const MESSAGE = {
    channel: 'C1',
    text: 'Corvana CRM: a new brand, Ledgerly, appeared',
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*Corvana CRM*' } }],
  };

  it('posts it once, with nothing unfolded from its links', async () => {
    const { asked, options } = slack({ ok: true, channel: 'C1', ts: '1764648000.000100' });
    expect(await postMessage(TOKEN, MESSAGE, options)).toEqual({ ok: true, ts: '1764648000.000100' });
    const [request] = asked as [Asked];
    expect(request.url.href).toBe('https://slack.com/api/chat.postMessage');
    expect(headersOf(request).get('content-type')).toBe('application/json; charset=utf-8');
    expect(JSON.parse(request.init.body as string)).toEqual({
      ...MESSAGE,
      unfurl_links: false,
      unfurl_media: false,
    });
  });

  it('tells a lost connection, a closed channel, a busy Slack and a mistake of ours apart', async () => {
    for (const [answer, kind, error] of [
      [{ ok: false, error: 'token_revoked' }, 'connection', 'token_revoked'],
      [{ ok: false, error: 'account_inactive' }, 'connection', 'account_inactive'],
      [{ ok: false, error: 'missing_scope' }, 'connection', 'missing_scope'],
      [{ ok: false, error: 'not_in_channel' }, 'channel', 'not_in_channel'],
      [{ ok: false, error: 'is_archived' }, 'channel', 'is_archived'],
      [{ ok: false, error: 'restricted_action_read_only_channel' }, 'channel', undefined],
      [{ ok: false, error: 'internal_error' }, 'later', 'internal_error'],
      [{ ok: false, error: 'invalid_blocks' }, 'message', 'invalid_blocks'],
      [new Response('<html>', { status: 200 }), 'later', 'unreadable_answer'],
      [new Response('', { status: 503 }), 'later', 'service_unavailable'],
      [new DOMException('timed out', 'TimeoutError'), 'later', 'unreachable'],
    ] as const) {
      const outcome = await postMessage(TOKEN, MESSAGE, slack(answer).options);
      expect(outcome).toMatchObject({ ok: false, kind, ...(error ? { error } : {}) });
    }
  });

  it('repeats nothing Slack said that is not one of its words', async () => {
    const outcome = await postMessage(
      TOKEN,
      MESSAGE,
      slack({ ok: false, error: '<script>alert(1)</script>' }).options,
    );
    expect(outcome).toMatchObject({ error: 'unknown_error', kind: 'message' });
  });
});

describe('what a failure is called', () => {
  it('has words for the agency, whatever Slack says', () => {
    expect(failureWords('channel_not_found')).toBe(
      'the channel was deleted, or is private and our app is not in it',
    );
    expect(failureKind('token_expired')).toBe('connection');
    expect(failureWords('token_expired')).toBe('our access to your Slack no longer works');
    expect(failureWords('ekm_access_denied')).toBe('Slack did not take the message');
  });
});
