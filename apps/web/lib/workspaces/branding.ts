import type { ReportSender } from '@cq/reports/branding';
import { PRODUCT } from '@cq/ui/brand';
import type { AppSupabase } from '../supabase/server';
import { refused, type Done, type Failure } from './flows';
import { WORKSPACE_MESSAGES } from './messages';

/*
 * A workspace's report branding (F1-13, F6-01), with the person's own session: members read it, and the
 * database lets only Owners and Admins change it. Each report keeps the branding it was published with.
 */

export async function fetchBranding(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<ReportSender | null> {
  const { data, error } = await supabase
    .from('workspace_branding')
    .select('display_name, accent, logo, footer, cta_label, cta_url, sender_name, reply_to')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the branding: ${error.message}`);
  return data;
}

/**
 * Whether our name can be read in the address that an agency's reports open at (F6-02): the one place left
 * for it on a plan with the agency's own branding (F6-15, S13-21), so the screens do not say "nowhere".
 */
export const namesUs = (host: string): boolean => host.toLowerCase().includes(PRODUCT.name.toLowerCase());

const CONTEXT = 'Saving the branding';

export async function saveBranding(
  supabase: AppSupabase,
  workspaceId: string,
  branding: ReportSender,
): Promise<Done | Failure> {
  // Not an upsert: that would need the right to change which workspace a row belongs to.
  const change = () =>
    supabase
      .from('workspace_branding')
      .update(branding)
      .eq('workspace_id', workspaceId)
      .select('workspace_id');
  const changed = await change();
  if (changed.error) return refused(changed.error, CONTEXT);
  if (changed.data.length > 0) return { ok: true };

  // Nothing was there yet, or not for this person to change: then the database refuses the insert too.
  const { error } = await supabase
    .from('workspace_branding')
    .insert({ workspace_id: workspaceId, ...branding });
  if (!error) return { ok: true };
  const notAllowed: Failure = { ok: false, error: WORKSPACE_MESSAGES.notAdmin };
  if (error.code === '42501') return notAllowed;
  if (error.code !== '23505') return refused(error, CONTEXT);
  // Somebody else's first save came in between.
  const again = await change();
  if (again.error) return refused(again.error, CONTEXT);
  return again.data.length > 0 ? { ok: true } : notAllowed;
}
