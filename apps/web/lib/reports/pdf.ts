import { clientReportPdfObjectKey } from '@cq/adapters/storage';
import { reportFileName } from '@cq/reports';
import { attachment, storedPdf } from '../pdf';
import type { ReadableFiles } from '../storage';
import { json, workspaceFor, type Caller } from '../workspaces/api';
import { isUuid } from '../workspaces/ids';

/** What a browser that cannot read a report's own file name saves it as. */
export const PLAIN_FILE_NAME = 'AI visibility report.pdf';

/**
 * A monthly report's PDF for the workspace's own people, from the archive (F6-11):
 * GET /api/workspaces/:id/projects/:id/reports/:id/pdf. It is theirs to download after its link has
 * stopped too.
 */
export async function memberReportPdf(
  caller: Caller,
  workspaceId: string,
  projectId: string,
  reportId: string,
  store: ReadableFiles | null,
): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, () => true);
  if (workspace instanceof Response) return workspace;
  if (!isUuid(projectId) || !isUuid(reportId)) return json(404, { error: 'not_found' });
  const [report, link] = await Promise.all([
    caller.supabase
      .from('client_reports')
      .select('report, pdf_state')
      .eq('workspace_id', workspace.id)
      .eq('project_id', projectId)
      .eq('id', reportId)
      .maybeSingle(),
    caller.supabase
      .from('client_links')
      .select('token')
      .eq('workspace_id', workspace.id)
      .eq('kind', 'report')
      .eq('report_id', reportId)
      .maybeSingle(),
  ]);
  const failed = report.error ?? link.error;
  if (failed) {
    console.error('Reading a report for its PDF failed:', failed.message);
    return json(500, { error: 'unavailable' });
  }
  if (!report.data?.report || report.data.pdf_state !== 'ready' || !link.data)
    return json(404, { error: 'not_found' });
  return storedPdf(
    store,
    clientReportPdfObjectKey(link.data.token),
    attachment(reportFileName(report.data.report), PLAIN_FILE_NAME),
  );
}
