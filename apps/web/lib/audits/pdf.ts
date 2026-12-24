import { auditPdfObjectKey } from '@cq/adapters/storage';
import { auditLinkPath } from '@cq/core';
import { attachment, storedPdf, toPage } from '../pdf';
import type { ReadableFiles } from '../storage';
import type { AppSupabase } from '../supabase/server';
import { json, workspaceFor, type Caller } from '../workspaces/api';
import { isUuid } from '../workspaces/ids';
import { isReportToken } from './shared';

/*
 * The report's PDF (step 10 section 4.5; F1-13), printed from the same page and kept in our storage.
 * Whoever may open the report may save it.
 */

/** "AI visibility audit - Corvana CRM.pdf", in a header any browser reads. */
export function pdfDisposition(brand: string): string {
  // Characters a file's name cannot hold on some system, control characters among them.
  const name = brand
    .replace(/[\p{Cc}"*/:<>?\\|]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return attachment(`AI visibility audit - ${name}.pdf`, 'AI visibility audit.pdf');
}

const pdfResponse = (store: ReadableFiles | null, token: string, brand: string): Promise<Response> =>
  storedPdf(store, auditPdfObjectKey(token), pdfDisposition(brand));

/**
 * The PDF behind a report's public link. Anything but a live report with a PDF leads back to the
 * report's own page, which says in its owner's name what is the matter.
 */
export async function sharedPdfResponse(
  supabase: AppSupabase,
  token: string,
  store: ReadableFiles | null,
): Promise<Response> {
  const toReport = () => toPage(auditLinkPath(token));
  if (!isReportToken(token)) return toReport();
  const { data: shared, error } = await supabase.rpc('shared_audit', { p_token: token });
  if (error) throw new Error(`Could not read the shared report: ${error.message}`);
  if (shared?.state !== 'live' || shared.pdf !== 'ready') return toReport();
  return pdfResponse(store, token, shared.report.brand);
}

/**
 * The PDF for the workspace's own people, from the audit's page: GET /api/workspaces/:id/audits/:id/pdf.
 * It is theirs to download after the public link has run out too.
 */
export async function memberPdfResponse(
  caller: Caller,
  workspaceId: string,
  auditId: string,
  store: ReadableFiles | null,
): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, () => true);
  if (workspace instanceof Response) return workspace;
  if (!isUuid(auditId)) return json(404, { error: 'not_found' });
  const { data: audit, error } = await caller.supabase
    .from('audits')
    .select('id, brand_name, link_token, pdf_state')
    .eq('workspace_id', workspace.id)
    .eq('id', auditId)
    .maybeSingle();
  if (error) {
    console.error('Reading an audit failed:', error.message);
    return json(500, { error: 'unavailable' });
  }
  if (!audit?.link_token || audit.pdf_state !== 'ready') return json(404, { error: 'not_found' });
  return pdfResponse(store, audit.link_token, audit.brand_name);
}
