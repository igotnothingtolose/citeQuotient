/**
 * What Slack's refusals mean for an alert (section 4.4 and 4.7). `connection`: the token no longer
 * works, so nothing can be posted until somebody connects Slack again. `channel`: this channel takes no
 * message from us. `later`: Slack is busy or away, and the same call may go through in a while.
 * `message`: Slack does not take this message as it is, which is a mistake of ours.
 */
export type SlackFailureKind = 'connection' | 'channel' | 'later' | 'message';

export interface SlackFailure {
  readonly ok: false;
  readonly kind: SlackFailureKind;
  /** Slack's own word for it, such as `token_revoked`. */
  readonly error: string;
  /** How long Slack asked to be left alone. */
  readonly waitMs: number | null;
}

const CONNECTION = new Set([
  'account_inactive',
  'app_uninstalled',
  'invalid_auth',
  'missing_scope',
  'not_allowed_token_type',
  'not_authed',
  'org_login_required',
  'team_access_not_granted',
  'token_expired',
  'token_revoked',
]);

const CHANNEL = new Set([
  'channel_not_found',
  'ekm_access_denied',
  'is_archived',
  'no_permission',
  'not_in_channel',
  'restricted_action',
  'restricted_action_non_threadable_channel',
  'restricted_action_read_only_channel',
  'restricted_action_thread_only_channel',
]);

const LATER = new Set([
  'accesslimited',
  'fatal_error',
  'internal_error',
  'message_limit_exceeded',
  'rate_limited',
  'ratelimited',
  'request_timeout',
  'service_unavailable',
  'team_added_to_org',
]);

export function failureKind(error: string): SlackFailureKind {
  if (CONNECTION.has(error)) return 'connection';
  if (CHANNEL.has(error)) return 'channel';
  return LATER.has(error) ? 'later' : 'message';
}

/** Why Slack took no message, in words an agency can act on. */
export const SLACK_FAILURE_WORDS: Readonly<Record<string, string>> = {
  account_inactive: 'our app was removed from your Slack',
  app_uninstalled: 'our app was removed from your Slack',
  token_revoked: 'our access to your Slack was revoked',
  tokens_revoked: 'our access to your Slack was revoked',
  invalid_auth: 'our access to your Slack no longer works',
  channel_not_found: 'the channel was deleted, or is private and our app is not in it',
  not_in_channel: 'our app is not in the channel',
  is_archived: 'the channel is archived',
  restricted_action: 'your Slack lets only some people post in the channel',
  restricted_action_read_only_channel: 'the channel is read-only',
  // Two of ours, for what stops a message before Slack is asked.
  not_connected: 'Slack was disconnected',
  token_unreadable: 'we could not use our access to your Slack',
};

export const failureWords = (error: string): string =>
  SLACK_FAILURE_WORDS[error] ??
  (failureKind(error) === 'connection'
    ? 'our access to your Slack no longer works'
    : 'Slack did not take the message');
