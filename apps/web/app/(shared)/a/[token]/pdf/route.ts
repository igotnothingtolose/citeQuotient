import { sharedPdfResponse } from '../../../../../lib/audits/pdf';
import { fileStore } from '../../../../../lib/storage';
import { createClient } from '../../../../../lib/supabase/server';

/** The report as a PDF, for whoever holds its link (F1-13). No sign-in, and no view counted. */
export async function GET(_request: Request, ctx: RouteContext<'/a/[token]/pdf'>) {
  const { token } = await ctx.params;
  return sharedPdfResponse(await createClient(), token, fileStore());
}
