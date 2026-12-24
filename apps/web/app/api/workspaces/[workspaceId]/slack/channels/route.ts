import { channelsResponse, slackApp } from '../../../../../../lib/alerts/slack';
import { getSessionUser } from '../../../../../../lib/auth/session';
import { createClient } from '../../../../../../lib/supabase/server';

/** The Slack channels a project's alerts can go to (step 14; F7-06): the Owner and the Admins only. */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/slack/channels'>,
) {
  const { workspaceId } = await ctx.params;
  const user = await getSessionUser();
  return channelsResponse(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    slackApp(),
  );
}
