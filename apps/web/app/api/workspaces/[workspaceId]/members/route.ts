import { getSessionUser } from '../../../../../lib/auth/session';
import { createClient } from '../../../../../lib/supabase/server';
import { membersResponse } from '../../../../../lib/workspaces/api';

/** The team and pending invites: Owners and Admins only (SP-04; step 03 testing instruction 3). */
export async function GET(_request: Request, ctx: RouteContext<'/api/workspaces/[workspaceId]/members'>) {
  const { workspaceId } = await ctx.params;
  const user = await getSessionUser();
  return membersResponse({ supabase: await createClient(), userId: user?.id ?? null }, workspaceId);
}
