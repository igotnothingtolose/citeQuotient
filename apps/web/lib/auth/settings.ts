import { readSupabaseConfig } from '../supabase/config';

/**
 * Whether the Supabase project has Google sign-in turned on, from Auth's public settings, so the
 * Google button appears only where it works: locally and on a new project it is off until a
 * Google Cloud OAuth client is configured (docs/runbooks/auth.md). Cached for five minutes.
 */
export async function googleSignInEnabled(): Promise<boolean> {
  const config = readSupabaseConfig();
  if (!config) return false;
  try {
    const response = await fetch(new URL('/auth/v1/settings', config.url), {
      headers: { apikey: config.anonKey },
      next: { revalidate: 300 },
    });
    if (!response.ok) return false;
    const settings = (await response.json()) as { external?: { google?: unknown } };
    return settings.external?.google === true;
  } catch {
    return false;
  }
}
