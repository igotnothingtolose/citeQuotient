import { booksDownload } from '../../../../../lib/admin/books';
import { getSessionUser } from '../../../../../lib/auth/session';
import { fileStore } from '../../../../../lib/storage';
import { createClient } from '../../../../../lib/supabase/server';

/** A month's books for our accountant, for the founders alone (F8-15, SP-31). */
export async function GET(_request: Request, ctx: RouteContext<'/api/admin/books/[month]'>) {
  const { month } = await ctx.params;
  const user = await getSessionUser();
  return booksDownload({ supabase: await createClient(), userId: user?.id ?? null }, month, fileStore());
}
