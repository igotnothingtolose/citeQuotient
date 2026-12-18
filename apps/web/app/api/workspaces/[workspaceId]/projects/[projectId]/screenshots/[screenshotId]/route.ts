import { getSessionUser } from '../../../../../../../../lib/auth/session';
import { screenshotImageResponse } from '../../../../../../../../lib/evidence/screenshots';
import { fileStore } from '../../../../../../../../lib/storage';
import { createClient } from '../../../../../../../../lib/supabase/server';

/** A screenshot taken on request (step 09 section 4.3), from our own storage, for members only. */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/projects/[projectId]/screenshots/[screenshotId]'>,
) {
  const { workspaceId, projectId, screenshotId } = await ctx.params;
  const user = await getSessionUser();
  return screenshotImageResponse(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    projectId,
    screenshotId,
    fileStore(),
  );
}
