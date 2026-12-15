'use server';

import { MONITOR_EVERY_SECONDS } from '@cq/core';
import { revalidatePath } from 'next/cache';
import {
  ADMIN_MESSAGES,
  requestDeadLetterAction,
  resolveAlert,
  resumeSubmissions,
  type OpsResult,
} from '../../lib/admin/ops';
import { MESSAGES } from '../../lib/auth/messages';
import { getSessionUser } from '../../lib/auth/session';
import { createClient, type AppSupabase } from '../../lib/supabase/server';
import { isUuid } from '../../lib/workspaces/ids';
import type { FormState } from '../(app)/states';

/*
 * The founders' actions on /admin. Each is a public POST endpoint: it needs a signed-in person, and
 * the database function it calls checks again that the person is a founder (SP-05), so anyone else
 * gets "Only the founders can do this".
 */

const MINUTES = MONITOR_EVERY_SECONDS / 60;

async function asFounder(
  run: (supabase: AppSupabase) => Promise<OpsResult>,
  notice: string,
): Promise<FormState> {
  const user = await getSessionUser();
  if (!user) return { error: MESSAGES.sessionExpired };
  const result = await run(await createClient());
  if (!result.ok) return { error: result.error };
  revalidatePath('/admin');
  return { notice };
}

/** Retry or discard one dead letter; the workers' monitor applies it within minutes. */
export async function deadLetterAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const id = formData.get('id');
  const action = formData.get('action');
  if (!isUuid(id) || (action !== 'retry' && action !== 'discard')) {
    return { error: ADMIN_MESSAGES.invalid };
  }
  return asFounder(
    (supabase) => requestDeadLetterAction(supabase, id.toLowerCase(), action),
    action === 'retry'
      ? `Retry requested. The job goes back on its queue within ${MINUTES} minutes.`
      : `Discard requested. The job is removed within ${MINUTES} minutes.`,
  );
}

export async function resumeSubmissionsAction(_previous: FormState, _formData: FormData): Promise<FormState> {
  return asFounder(resumeSubmissions, 'Submissions resumed.');
}

export async function resolveAlertAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const id = formData.get('id');
  if (!isUuid(id)) return { error: ADMIN_MESSAGES.invalid };
  return asFounder((supabase) => resolveAlert(supabase, id.toLowerCase()), 'Alert resolved.');
}
