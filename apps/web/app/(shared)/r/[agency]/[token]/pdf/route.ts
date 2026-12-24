import { sharedReportPdf } from '../../../../../../lib/reports/shared';
import { fileStore } from '../../../../../../lib/storage';
import { createClient } from '../../../../../../lib/supabase/server';

/** The report as a PDF, for whoever holds its link (F6-10). No sign-in, and no view counted. */
export async function GET(_request: Request, ctx: RouteContext<'/r/[agency]/[token]/pdf'>) {
  const { agency, token } = await ctx.params;
  return sharedReportPdf(await createClient(), agency, token, fileStore());
}
