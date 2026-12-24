import { isClientLinkToken } from '../evidence/shared';
import { createClient } from '../supabase/server';

/**
 * Counts an opening of a report or a live view (F6-11). The database counts it when the link is live and
 * the reader is not one of the workspace's own people; the reader learns nothing either way.
 */
export async function countLinkView(token: string): Promise<Response> {
  if (isClientLinkToken(token)) {
    const supabase = await createClient();
    const { error } = await supabase.rpc('count_link_view', { p_token: token });
    if (error) console.error('Could not count a view of a client’s link:', error.code ?? 'no code');
  }
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
