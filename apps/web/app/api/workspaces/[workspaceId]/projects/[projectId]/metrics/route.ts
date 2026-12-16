import { getSessionUser } from '../../../../../../../lib/auth/session';
import { createClient } from '../../../../../../../lib/supabase/server';
import { projectMetricsResponse } from '../../../../../../../lib/tracking/export';

/** A week's metrics as CSV (F2-12): metrics only, never answers (SP-33). */
export async function GET(
  request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/projects/[projectId]/metrics'>,
) {
  const { workspaceId, projectId } = await ctx.params;
  const user = await getSessionUser();
  return projectMetricsResponse(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    projectId,
    new URL(request.url).searchParams,
  );
}
