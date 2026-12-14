import { NextResponse, type NextRequest } from 'next/server';
import { exchangeCode } from '../../../lib/auth/flows';
import { takeNext } from '../../../lib/auth/next-cookie';
import { createClient } from '../../../lib/supabase/server';

/**
 * Where Google sends people back with a code, as do Supabase's default email templates. Our own
 * templates link to /auth/confirm instead (decision S03-16).
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const result = searchParams.has('error')
    ? { ok: false as const }
    : await exchangeCode(await createClient(), searchParams.get('code'));
  const target = result.ok ? await takeNext() : '/sign-in?error=callback';
  const response = NextResponse.redirect(new URL(target, origin));
  // The response carries session cookies: never let a cache keep it.
  response.headers.set('cache-control', 'private, no-store');
  return response;
}
