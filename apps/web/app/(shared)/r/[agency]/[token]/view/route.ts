import { countLinkView } from '../../../../../../lib/reports/views';

/** One more opening of a report (F6-11), reported by the page itself. */
export async function POST(_request: Request, ctx: RouteContext<'/r/[agency]/[token]/view'>) {
  return countLinkView((await ctx.params).token);
}
