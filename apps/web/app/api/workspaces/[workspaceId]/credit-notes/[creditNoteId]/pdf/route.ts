import { getSessionUser } from '../../../../../../../lib/auth/session';
import { ownerDocumentPdf } from '../../../../../../../lib/billing/invoices';
import { fileStore } from '../../../../../../../lib/storage';
import { createClient } from '../../../../../../../lib/supabase/server';

/** The credit note of money we gave back as a PDF, for the Owner of the workspace that had paid (F8-17). */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/api/workspaces/[workspaceId]/credit-notes/[creditNoteId]/pdf'>,
) {
  const { workspaceId, creditNoteId } = await ctx.params;
  const user = await getSessionUser();
  return ownerDocumentPdf(
    { supabase: await createClient(), userId: user?.id ?? null },
    workspaceId,
    'credit_note',
    creditNoteId,
    fileStore(),
  );
}
