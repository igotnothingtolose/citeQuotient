import { isReportToken } from '../../../../../lib/audits/shared';
import { createClient } from '../../../../../lib/supabase/server';

/**
 * One more opening of a report (F1-13), reported by the page itself. The database counts it when the
 * link is live and the reader is not one of the workspace's own people; the reader learns nothing.
 */
export async function POST(_request: Request, ctx: RouteContext<'/a/[token]/view'>) {
  const { token } = await ctx.params;
  if (isReportToken(token)) {
    const supabase = await createClient();
    const { error } = await supabase.rpc('count_audit_view', { p_token: token });
    if (error) console.error('Could not count a report view:', error.code ?? 'no code');
  }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
