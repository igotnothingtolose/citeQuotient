import { getSessionUser } from '../../../../../../../lib/auth/session';
import { answersCsvResponse } from '../../../../../../../lib/evidence/export';
import { createClient } from '../../../../../../../lib/supabase/server';

/** The answers behind a number as a processed CSV (step 09 section 4.7): derived fields only (SP-33). */
export async function GET(
  request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/projects/[projectId]/answers'>,
) {
  const { workspaceId, projectId } = await ctx.params;
  const user = await getSessionUser();
  const url = new URL(request.url);
  return answersCsvResponse(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    projectId,
    url.searchParams,
    url.origin,
  );
}
