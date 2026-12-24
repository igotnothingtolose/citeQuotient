import { ALERTS_ON_FLAG } from '@cq/core';
import type { AppSupabase } from '../supabase/server';
import { refusedOps, type OpsResult } from './ops';

/*
 * The founders' switch for client alerts (step 14 section 7; S14-20): the worker runs the rules from the
 * first day, but no project is told anything until the replay's false-alarm rate has been read and
 * somebody turns this on.
 */

/** Since when alerts are on; null while they are off. */
export async function fetchAlertSwitch(supabase: AppSupabase): Promise<{ readonly since: string } | null> {
  const { data, error } = await supabase
    .from('ops_flags')
    .select('value, updated_at')
    .eq('key', ALERTS_ON_FLAG)
    .maybeSingle();
  if (error) throw new Error(`The switch for client alerts could not be read (${error.code ?? 'error'})`);
  if (!data) return null;
  const { since } = (data.value ?? {}) as { readonly since?: unknown };
  return { since: typeof since === 'string' ? since : data.updated_at };
}

export async function setClientAlerts(supabase: AppSupabase, on: boolean): Promise<OpsResult> {
  const { error } = await supabase.rpc('set_client_alerts', { p_on: on });
  return error ? refusedOps(error) : { ok: true };
}
