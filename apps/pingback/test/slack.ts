import { createHmac } from 'node:crypto';

// Messages as Slack sends and signs them. The workspaces and the secret are made up.

export const SIGNING_SECRET = Buffer.alloc(16, 7).toString('hex');
export const TEAM = 'T0NORTHLIGHT';

export const slackMessage = (event: Record<string, unknown>, over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    token: 'deprecated-verification-token',
    team_id: TEAM,
    api_app_id: 'A0APP',
    event,
    type: 'event_callback',
    event_id: 'Ev0UNINSTALL',
    event_time: 1764559867,
    ...over,
  });

export const slackSignature = (secret: string, timestamp: number | string, body: string): string =>
  `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex')}`;
