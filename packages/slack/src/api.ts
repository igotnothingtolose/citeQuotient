import { failureKind, type SlackFailure } from './failures';

/**
 * The few calls of Slack's Web API that alerts need. Each is one request that never throws: what went
 * wrong is in its answer, and trying again is the caller's to decide. Nothing here logs, because a token
 * or a client's name in a log would be a leak.
 */

export interface SlackOptions {
  readonly fetch?: typeof fetch;
}

const API_URL = 'https://slack.com/api/';
const AUTHORIZE_URL = 'https://slack.com/oauth/v2/authorize';
const TIMEOUT_MS = 10_000;

/**
 * What the app asks for: to post, also in public channels nobody has invited it to, and to list the
 * channels there are to pick from. It cannot read a message.
 */
export const SLACK_SCOPES = ['chat:write', 'chat:write.public', 'channels:read', 'groups:read'] as const;

type Fields = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};
const textOf = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const failed = (error: string, waitMs: number | null = null): SlackFailure => ({
  ok: false,
  kind: failureKind(error),
  error,
  waitMs,
});
/** Slack was not reached, or did not answer as Slack does. */
const away = (error: string, waitMs: number | null = null): SlackFailure => ({
  ok: false,
  kind: 'later',
  error,
  waitMs,
});

/** Slack's word for an error, and nothing else that could get into a log or a page. */
const errorWord = (value: unknown): string =>
  typeof value === 'string' && /^[a-z0-9_]{1,64}$/.test(value) ? value : 'unknown_error';

/** Seconds, as `Retry-After` gives them. */
function waitOf(response: Response): number | null {
  const seconds = Number(response.headers.get('retry-after') ?? NaN);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

async function call(
  method: string,
  init: RequestInit & { readonly query?: URLSearchParams },
  options: SlackOptions,
): Promise<{ readonly ok: true; readonly data: Fields } | SlackFailure> {
  const { query, ...request } = init;
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(`${API_URL}${method}${query ? `?${query.toString()}` : ''}`, {
      ...request,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return away('unreachable');
  }
  if (response.status === 429) return away('ratelimited', waitOf(response));
  if (response.status >= 500) return away('service_unavailable', waitOf(response));
  const data = fields(await response.json().catch(() => null));
  if (data.ok === true) return { ok: true, data };
  return data.ok === false ? failed(errorWord(data.error)) : away('unreadable_answer');
}

const bearer = (token: string): Readonly<Record<string, string>> => ({ Authorization: `Bearer ${token}` });

// Connecting ----------------------------------------------------------------------------------------

/** Where a browser goes to let our app into a Slack workspace. Slack sends it back with `state`. */
export function authorizeUrl(input: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
}): string {
  const query = new URLSearchParams({
    client_id: input.clientId,
    scope: SLACK_SCOPES.join(','),
    redirect_uri: input.redirectUri,
    state: input.state,
  });
  return `${AUTHORIZE_URL}?${query.toString()}`;
}

/** Our app in one Slack workspace. */
export interface SlackInstallation {
  readonly team: { readonly id: string; readonly name: string };
  readonly botUserId: string;
  readonly token: string;
}

/**
 * Trades the code Slack sent the browser back with for the bot's token. A code works once, for 10
 * minutes. An installation for a whole Enterprise organisation belongs to no one workspace, so it is
 * refused (`enterprise_install`): its channels could not be told apart.
 */
export async function exchangeCode(
  app: { readonly clientId: string; readonly clientSecret: string },
  grant: { readonly code: string; readonly redirectUri: string },
  options: SlackOptions = {},
): Promise<{ readonly ok: true; readonly installation: SlackInstallation } | SlackFailure> {
  const answer = await call(
    'oauth.v2.access',
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ code: grant.code, redirect_uri: grant.redirectUri }).toString(),
    },
    options,
  );
  if (!answer.ok) return answer;
  const { data } = answer;
  if (data.is_enterprise_install === true) return failed('enterprise_install');
  const team = fields(data.team);
  const [id, token, botUserId] = [textOf(team.id), textOf(data.access_token), textOf(data.bot_user_id)];
  if (!id || !token || !botUserId || data.token_type !== 'bot') return failed('unreadable_answer');
  const granted = new Set((textOf(data.scope) ?? '').split(','));
  if (!SLACK_SCOPES.every((scope) => granted.has(scope))) return failed('missing_scope');
  return { ok: true, installation: { team: { id, name: textOf(team.name) ?? id }, botUserId, token } };
}

/** Whether the token still works: `connection` when it does not. */
export async function checkToken(
  token: string,
  options: SlackOptions = {},
): Promise<{ readonly ok: true } | SlackFailure> {
  const answer = await call('auth.test', { method: 'POST', headers: bearer(token) }, options);
  return answer.ok ? { ok: true } : answer;
}

/** Gives the token up in Slack, which switches our bot off there (SP-30: "revocable"). */
export async function revokeToken(
  token: string,
  options: SlackOptions = {},
): Promise<{ readonly ok: true } | SlackFailure> {
  const answer = await call('auth.revoke', { method: 'POST', headers: bearer(token) }, options);
  // One that no longer works is as good as given up.
  return answer.ok || answer.kind === 'connection' ? { ok: true } : answer;
}

// Channels and messages -------------------------------------------------------------------------------

export interface SlackChannel {
  readonly id: string;
  readonly name: string;
  readonly isPrivate: boolean;
}

/** Slack gives at most this many channels a page, and we read at most this many pages. */
const PAGE = 200;
export const MAX_CHANNEL_PAGES = 15;

/**
 * The channels our app can post in, by name: every public one, and the private ones it was invited to.
 * `complete` is false when there are more than we read.
 */
export async function listChannels(
  token: string,
  options: SlackOptions = {},
): Promise<
  { readonly ok: true; readonly channels: readonly SlackChannel[]; readonly complete: boolean } | SlackFailure
> {
  const channels = new Map<string, SlackChannel>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_CHANNEL_PAGES; page += 1) {
    const answer = await call(
      'conversations.list',
      {
        method: 'GET',
        headers: bearer(token),
        query: new URLSearchParams({
          types: 'public_channel,private_channel',
          exclude_archived: 'true',
          limit: String(PAGE),
          ...(cursor ? { cursor } : {}),
        }),
      },
      options,
    );
    if (!answer.ok) return answer;
    const listed: unknown = answer.data.channels;
    for (const each of Array.isArray(listed) ? listed.map(fields) : []) {
      const [id, name] = [textOf(each.id), textOf(each.name)];
      if (id && name && each.is_archived !== true)
        channels.set(id, { id, name, isPrivate: each.is_private === true });
    }
    cursor = textOf(fields(answer.data.response_metadata).next_cursor);
    if (!cursor) break;
  }
  return {
    ok: true,
    channels: [...channels.values()].sort((a, b) => a.name.localeCompare(b.name)),
    complete: cursor === null,
  };
}

export interface SlackMessage {
  readonly channel: string;
  /** Shown in notifications, and by clients that show no blocks. */
  readonly text: string;
  readonly blocks: readonly Readonly<Record<string, unknown>>[];
}

/** Posts one message; `ts` is what Slack knows it by. */
export async function postMessage(
  token: string,
  message: SlackMessage,
  options: SlackOptions = {},
): Promise<{ readonly ok: true; readonly ts: string | null } | SlackFailure> {
  const answer = await call(
    'chat.postMessage',
    {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json; charset=utf-8' },
      // Our links lead to pages behind a sign-in: there is nothing for Slack to show of them.
      body: JSON.stringify({ ...message, unfurl_links: false, unfurl_media: false }),
    },
    options,
  );
  return answer.ok ? { ok: true, ts: textOf(answer.data.ts) } : answer;
}
