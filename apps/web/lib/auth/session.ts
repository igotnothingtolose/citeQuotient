import { redirect } from 'next/navigation';
import { cache } from 'react';
import { createClient } from '../supabase/server';
import { missingConsents } from './flows';
import { safeNextPath, signInUrl } from './paths';

/**
 * Server-side session helpers (step 03 section 4.1). Pages and actions ask for the person here;
 * the proxy has already refreshed an expired access token by the time they run.
 */

export interface SessionUser {
  readonly id: string;
  readonly email: string;
  /** From the sign-up form or Google; null for accounts made by a magic link from sign-in. */
  readonly name: string | null;
}

/** The signed-in person, from their verified access token, or null. Once per request. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims.sub) return null;
  const { claims } = data;
  const fullName: unknown = claims.user_metadata?.full_name;
  return {
    id: claims.sub,
    email: typeof claims.email === 'string' ? claims.email : '',
    name: typeof fullName === 'string' && fullName.trim() !== '' ? fullName.trim() : null,
  };
});

/** The signed-in person; anyone else goes to sign-in and comes back to `next` afterwards. */
export async function requireUser(next: string): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect(signInUrl(next));
  return user;
}

/**
 * The signed-in person, once they have agreed to the current terms and privacy policy (SP-33);
 * anyone who has not goes to the consent page first. Every page of the app goes through this.
 */
export async function requireConsentedUser(next: string): Promise<SessionUser> {
  const user = await requireUser(next);
  const missing = await missingConsents(await createClient());
  if (missing.length > 0) {
    const path = safeNextPath(next);
    redirect(path === '/' ? '/consent' : `/consent?next=${encodeURIComponent(path)}`);
  }
  return user;
}
