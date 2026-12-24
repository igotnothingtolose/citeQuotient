import { countLinkView } from '../../../../../../lib/reports/views';

/** One more opening of a client's live view (F6-11), reported by the page itself. */
export async function POST(_request: Request, ctx: RouteContext<'/live/[agency]/[token]/view'>) {
  return countLinkView((await ctx.params).token);
}
