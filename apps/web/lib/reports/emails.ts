import { isClientLinkToken } from '../evidence/shared';
import { createClient } from '../supabase/server';

/**
 * Stops a reader's report emails, or starts them again (F6-14), by the token in one of them. A token
 * nobody was sent changes nothing. Returns the database's error code when it could not be done.
 */
export async function setReportEmails(token: string, on: boolean): Promise<string | null> {
  if (!isClientLinkToken(token)) return null;
  const supabase = await createClient();
  const { error } = await supabase.rpc('set_report_emails', { p_token: token, p_on: on });
  return error ? (error.code ?? 'no code') : null;
}
