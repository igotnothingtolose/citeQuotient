import { getSessionUser } from '../../../../../lib/auth/session';
import { createClient } from '../../../../../lib/supabase/server';
import { billingResponse } from '../../../../../lib/workspaces/api';

/** The workspace's billing summary: the Owner only (SP-04; step 03 testing instruction 3). */
export async function GET(_request: Request, ctx: RouteContext<'/api/workspaces/[workspaceId]/billing'>) {
  const { workspaceId } = await ctx.params;
  const user = await getSessionUser();
  return billingResponse({ supabase: await createClient(), userId: user?.id ?? null }, workspaceId);
}
