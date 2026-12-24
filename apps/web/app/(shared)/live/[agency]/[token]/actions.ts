'use server';

import { plural } from '@cq/audit';
import { liveViewPath } from '@cq/core';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { isClientLinkToken } from '../../../../../lib/evidence/shared';
import { VIEW_PASS } from '../../../../../lib/reports/live-view';
import { createClient } from '../../../../../lib/supabase/server';
import type { FormState } from '../../../../(app)/states';

const FAILED = 'We could not check that just now. Try again in a minute.';

/**
 * Tries a live view's passcode (F6-12). The database compares it, counts the wrong ones and closes the
 * door for a while after ten; the pass it gives for a right one stays in this browser, for this view
 * alone. A link that has stopped meanwhile shows why on its own page.
 */
export async function unlockView(
  agency: string,
  token: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const typed = formData.get('passcode');
  const passcode = typeof typed === 'string' ? typed.trim() : '';
  if (passcode === '') return { error: 'Enter the passcode.' };
  const path = liveViewPath(agency, token);
  if (!isClientLinkToken(token)) redirect(path);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc('unlock_view', { p_token: token, p_passcode: passcode });
  if (error) {
    console.error('Could not check a live view’s passcode:', error.code ?? 'no code');
    return { error: FAILED };
  }
  if (data.state === 'wrong') return { error: 'That passcode doesn’t match.' };
  if (data.state === 'wait') {
    const minutes = Math.max(1, Math.ceil((Date.parse(data.until) - Date.now()) / 60_000));
    return { error: `Too many tries. Try again in ${plural(minutes, 'minute')}.` };
  }
  if (data.state === 'open')
    (await cookies()).set(VIEW_PASS, data.pass, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path,
      expires: new Date(data.until),
    });
  redirect(path);
}
