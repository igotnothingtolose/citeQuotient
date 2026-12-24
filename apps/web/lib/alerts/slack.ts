import {
  authorizeUrl,
  exchangeCode,
  failureWords,
  listChannels,
  openToken,
  revokeToken,
  sealToken,
  type SlackChannel,
  type SlackFailure,
  type SlackOptions,
} from '@cq/slack';
import type { AppSupabase } from '../supabase/server';
import { fetchMyWorkspaces } from '../workspaces/access';
import { json, workspaceFor, type Caller } from '../workspaces/api';
import { refused, type Failure } from '../workspaces/flows';
import { canManageTeam } from '../workspaces/roles';
import type { SlackOutcome } from './slack-words';

/*
 * A workspace's connection to its own Slack (step 14 section 4.4; F7-06, SP-30): the way there and back,
 * the channels there are to pick from, and giving our access up. The Owner and the Admins make it, and the
 * database checks that with their session (S14-15). The bot's token is encrypted before it is stored and
 * opened only to call Slack; it is in no page, answer or log.
 */

/** Our Slack app, and the key its tokens are encrypted with. */
export interface SlackApp {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly key: string;
}

/** Null where Slack was not set up (docs/runbooks/deployment.md, "Slack for alerts"). */
export function slackApp(env: NodeJS.ProcessEnv = process.env): SlackApp | null {
  const [clientId, clientSecret, key] = [
    env.SLACK_CLIENT_ID,
    env.SLACK_CLIENT_SECRET,
    env.TOKEN_ENCRYPTION_KEY,
  ].map((value) => value?.trim());
  return clientId && clientSecret && key ? { clientId, clientSecret, key } : null;
}

/** Where Slack sends people back. It takes only addresses that our app lists there. */
const callbackUrl = (origin: string): string => `${origin}/slack/callback`;

/** Slack's page on which somebody approves our app, on the address they opened ours at. */
export const connectUrl = (app: SlackApp, origin: string, state: string): string =>
  authorizeUrl({ clientId: app.clientId, redirectUri: callbackUrl(origin), state });

/** Gives a token up in Slack. False when Slack did not confirm it, or our key does not open the box. */
async function giveUp(
  box: string | null,
  workspaceId: string,
  key: string | undefined,
  options: SlackOptions,
): Promise<boolean> {
  if (box === null) return true;
  const token = key === undefined ? null : openToken(box, workspaceId, key);
  return token !== null && (await revokeToken(token, options)).ok;
}

/** A code works once, for 10 minutes. */
const EXPIRED = new Set(['invalid_code', 'code_expired']);
const ORGANISATION = new Set(['enterprise_install', 'cannot_install_an_org_installed_app']);

/** Why Slack gave no token. */
function outcomeOf(failure: SlackFailure): SlackOutcome {
  if (EXPIRED.has(failure.error)) return 'expired';
  if (ORGANISATION.has(failure.error)) return 'organisation';
  if (failure.kind === 'later') return 'busy';
  // A mistake in our set-up, such as another app's client secret. Slack's word for it is no secret.
  console.error('Connecting Slack failed:', failure.error);
  return 'failed';
}

/** What Slack sent somebody back with, and whether their browser had begun it. */
export interface SlackReturn {
  readonly workspaceId: string;
  readonly begun: boolean;
  /** Slack's word for a refusal: `access_denied` when the person said no. */
  readonly error: string | null;
  readonly code: string | null;
  /** The origin the attempt began at. */
  readonly origin: string;
}

/** Trades the code for the bot's token, and keeps it encrypted. */
export async function finishConnection(
  { supabase, userId }: { readonly supabase: AppSupabase; readonly userId: string },
  app: SlackApp | null,
  back: SlackReturn,
  options: SlackOptions = {},
): Promise<SlackOutcome> {
  if (!back.begun) return 'expired';
  if (back.error !== null && back.error !== 'access_denied') {
    console.error('Slack refused the connection:', back.error.replace(/[^\w-]/g, '').slice(0, 64));
    return 'failed';
  }
  if (back.code === null || back.error !== null) return 'declined';
  if (app === null) return 'failed';
  // Before the code is traded, because that is what installs our app in their Slack.
  const workspace = (await fetchMyWorkspaces(supabase, userId)).find(({ id }) => id === back.workspaceId);
  if (!workspace || !canManageTeam(workspace.role)) return 'refused';

  const answer = await exchangeCode(app, { code: back.code, redirectUri: callbackUrl(back.origin) }, options);
  if (!answer.ok) return outcomeOf(answer);
  const { team, botUserId, token } = answer.installation;
  const { data: replaced, error } = await supabase.rpc('save_slack_connection', {
    p_workspace_id: workspace.id,
    p_team_id: team.id,
    p_team_name: team.name,
    p_bot_user_id: botUserId,
    p_token_box: sealToken(token, workspace.id, app.key),
  });
  if (error) {
    // The token is not given up: Slack may give the same one to a workspace that is already connected.
    refused(error, 'Keeping a Slack connection');
    return error.hint === 'not_admin' ? 'refused' : 'failed';
  }
  if (!(await giveUp(replaced, workspace.id, app.key, options)))
    console.error('The token of a replaced Slack connection was not given up');
  return 'connected';
}

/** Forgets the connection here, then gives our access up in Slack. */
export async function disconnect(
  supabase: AppSupabase,
  app: SlackApp | null,
  workspaceId: string,
  options: SlackOptions = {},
): Promise<{ readonly ok: true; readonly outcome: SlackOutcome } | Failure> {
  const { data: box, error } = await supabase.rpc('remove_slack_connection', { p_workspace_id: workspaceId });
  if (error) return refused(error, 'Disconnecting Slack');
  const given = await giveUp(box, workspaceId, app?.key, options);
  return { ok: true, outcome: given ? 'disconnected' : 'left' };
}

// The channels ---------------------------------------------------------------------------------------

export interface ChannelList {
  readonly channels: readonly SlackChannel[];
  /** False when Slack has more than we read. */
  readonly complete: boolean;
}

/** Why there is no list, in words for the settings. */
const noList = (status: number, message: string): Response => json(status, { message });

/**
 * GET /api/workspaces/:id/slack/channels: what our app can post in, for the Owner and the Admins. The page
 * asks for it by itself, so it neither waits for Slack nor asks again at every change of a setting.
 */
export async function channelsResponse(
  caller: Caller,
  workspaceId: string,
  app: SlackApp | null,
  options: SlackOptions = {},
): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, canManageTeam);
  if (workspace instanceof Response) return workspace;
  const { data: box, error } = await caller.supabase.rpc('slack_token_box', { p_workspace_id: workspace.id });
  if (error) {
    console.error('Reading a Slack connection failed:', error.message);
    return json(500, { error: 'unavailable' });
  }
  if (box === null) return noList(409, 'Slack is not connected. Connect it to choose a channel.');
  const token = app && openToken(box, workspace.id, app.key);
  if (token === null) return noList(409, 'We could not use our access to your Slack. Connect it again.');
  const listed = await listChannels(token, options);
  if (listed.ok) {
    const { channels, complete } = listed;
    return json(200, { channels, complete } satisfies ChannelList);
  }
  if (listed.kind === 'connection')
    return noList(409, `Slack gave no channels: ${failureWords(listed.error)}. Connect it again.`);
  if (listed.kind !== 'later') console.error('Listing Slack channels failed:', listed.error);
  return noList(502, 'Slack gave no channels just now. Try again in a few minutes.');
}
