import { unsubscribePath } from '@cq/core';
import { toPage } from '../../../../../lib/pdf';
import { setReportEmails } from '../../../../../lib/reports/emails';

/**
 * A mail program's own "Unsubscribe" button (RFC 8058): it posts here on its reader's behalf, with no
 * page and no question in between, and may try again when the answer is an error.
 */
export async function POST(_request: Request, ctx: RouteContext<'/u/[token]/one-click'>) {
  const problem = await setReportEmails((await ctx.params).token, false);
  if (problem) console.error('Could not stop a reader’s report emails:', problem);
  return new Response(null, { status: problem ? 503 : 200, headers: { 'cache-control': 'no-store' } });
}

/** Whoever opens the address in a browser gets the page that asks first: a visit alone stops nothing. */
export async function GET(_request: Request, ctx: RouteContext<'/u/[token]/one-click'>) {
  return toPage(unsubscribePath((await ctx.params).token));
}
