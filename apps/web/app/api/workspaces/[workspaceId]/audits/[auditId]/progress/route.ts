import { progressResponse } from '../../../../../../../lib/audits/progress';
import { getSessionUser } from '../../../../../../../lib/auth/session';
import { createClient } from '../../../../../../../lib/supabase/server';

/** Where a running audit stands (F1-08, F1-19): its stages and each engine's answers so far. */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/audits/[auditId]/progress'>,
) {
  const { workspaceId, auditId } = await ctx.params;
  const user = await getSessionUser();
  return progressResponse({ supabase: await createClient(), userId: user?.id ?? null }, workspaceId, auditId);
}
