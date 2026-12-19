import { memberPdfResponse } from '../../../../../../../lib/audits/pdf';
import { getSessionUser } from '../../../../../../../lib/auth/session';
import { fileStore } from '../../../../../../../lib/storage';
import { createClient } from '../../../../../../../lib/supabase/server';

/** An audit's report as a PDF, for the workspace's own people (F1-13). */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/audits/[auditId]/pdf'>,
) {
  const { workspaceId, auditId } = await ctx.params;
  const user = await getSessionUser();
  return memberPdfResponse(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    auditId,
    fileStore(),
  );
}
