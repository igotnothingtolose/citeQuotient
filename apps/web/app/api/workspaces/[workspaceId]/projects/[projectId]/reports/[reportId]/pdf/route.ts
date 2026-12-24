import { getSessionUser } from '../../../../../../../../../lib/auth/session';
import { memberReportPdf } from '../../../../../../../../../lib/reports/pdf';
import { fileStore } from '../../../../../../../../../lib/storage';
import { createClient } from '../../../../../../../../../lib/supabase/server';

/** A monthly report as a PDF, for the workspace's own people (F6-11). */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/projects/[projectId]/reports/[reportId]/pdf'>,
) {
  const { workspaceId, projectId, reportId } = await ctx.params;
  const user = await getSessionUser();
  return memberReportPdf(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    projectId,
    reportId,
    fileStore(),
  );
}
