import { NextResponse, type NextRequest } from 'next/server';
import { alertsHref } from '../../../lib/alerts/address';
import { finishConnection, slackApp } from '../../../lib/alerts/slack';
import { endAttempt, readAttempt } from '../../../lib/alerts/slack-state';
import type { SlackOutcome } from '../../../lib/alerts/slack-words';
import { signInUrl } from '../../../lib/auth/paths';
import { originFrom } from '../../../lib/auth/request';
import { getSessionUser } from '../../../lib/auth/session';
import { createClient } from '../../../lib/supabase/server';

/**
 * Where Slack sends somebody back who was asked to approve our app (step 14; F7-06, SP-30), with a code or
 * without. They land on the settings they came from, which say how it went. Somebody whose session has
 * ended meanwhile signs in first and comes back here.
 */
export async function GET(request: NextRequest) {
  const { pathname, search, searchParams, origin } = request.nextUrl;
  const to = (path: string) => {
    const response = NextResponse.redirect(new URL(path, origin));
    response.headers.set('cache-control', 'private, no-store');
    return response;
  };
  const user = await getSessionUser();
  if (!user) return to(signInUrl(`${pathname}${search}`));
  const state = searchParams.get('state');
  const attempt = readAttempt(state);
  // Nothing of ours: there is no project to go back to.
  if (!state || !attempt) return to('/');

  let slack: SlackOutcome;
  try {
    slack = await finishConnection({ supabase: await createClient(), userId: user.id }, slackApp(), {
      workspaceId: attempt.workspaceId,
      begun: await endAttempt(state),
      error: searchParams.get('error'),
      code: searchParams.get('code'),
      origin: originFrom(request.headers),
    });
  } catch (error) {
    console.error('Connecting Slack failed:', error instanceof Error ? error.message : 'unknown');
    slack = 'failed';
  }
  return to(alertsHref(`/w/${attempt.workspaceId}`, { tab: 'rules', project: attempt.projectId, slack }));
}
