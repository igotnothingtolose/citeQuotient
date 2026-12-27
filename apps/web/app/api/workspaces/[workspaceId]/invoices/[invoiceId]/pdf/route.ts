import { getSessionUser } from '../../../../../../../lib/auth/session';
import { ownerDocumentPdf } from '../../../../../../../lib/billing/invoices';
import { fileStore } from '../../../../../../../lib/storage';
import { createClient } from '../../../../../../../lib/supabase/server';

/** One of our invoices as a PDF, for the Owner of the workspace that paid it (F8-15). */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/invoices/[invoiceId]/pdf'>,
) {
  const { workspaceId, invoiceId } = await ctx.params;
  const user = await getSessionUser();
  return ownerDocumentPdf(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    'invoice',
    invoiceId,
    fileStore(),
  );
}
