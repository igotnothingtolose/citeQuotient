import { getSessionUser } from '../../../../../lib/auth/session';
import { ownerDataExport } from '../../../../../lib/billing/export';
import { fileStore } from '../../../../../lib/storage';
import { createClient } from '../../../../../lib/supabase/server';

/** The copy of a workspace's data that its Owner asked for (F8-13, SP-33). */
export async function GET(_request: Request, ctx: RouteContext<'/api/workspaces/[workspaceId]/export'>) {
  const { workspaceId } = await ctx.params;
  const user = await getSessionUser();
  return ownerDataExport(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    fileStore(),
  );
}
