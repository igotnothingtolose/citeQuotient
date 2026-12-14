import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { SIGNED_OUT_PAGES, isPublicPath, safeNextPath } from '../auth/paths';
import { readSupabaseConfig } from './config';
import type { Database } from './database';

/**
 * Runs before every page (proxy.ts): refreshes the visitor's Supabase session when its access token
 * has expired, writing the new cookies to the response, then keeps signed-out visitors off the
 * app's pages and signed-in ones off the sign-in pages (step 03 section 4.1).
 */
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request });
  const config = readSupabaseConfig();
  let signedIn = false;

  if (config) {
    const supabase = createServerClient<Database>(config.url, config.anonKey, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (toSet, headers) => {
          for (const { name, value } of toSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
          // Responses that set session cookies must never be cached for someone else.
          for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
        },
      },
    });
    // Verifies the session and refreshes it if needed. Nothing may run between creating the
    // client and this call, or a refresh could be lost.
    const { data } = await supabase.auth.getClaims();
    signedIn = typeof data?.claims.sub === 'string';
  }

  const { pathname, search } = request.nextUrl;
  if (!signedIn && !isPublicPath(pathname)) {
    const target = request.nextUrl.clone();
    target.pathname = '/sign-in';
    target.search = '';
    if (pathname !== '/') target.searchParams.set('next', `${pathname}${search}`);
    return redirectWithCookies(target, response);
  }
  if (signedIn && SIGNED_OUT_PAGES.has(pathname)) {
    // Already signed in, perhaps in another tab: go on to where the sign-in page would have led.
    const next = safeNextPath(request.nextUrl.searchParams.get('next'));
    return redirectWithCookies(new URL(next, request.url), response);
  }
  return response;
}

/** A redirect that keeps any session cookies the refresh just set. */
function redirectWithCookies(target: URL, from: NextResponse): NextResponse {
  const redirect = NextResponse.redirect(target);
  for (const cookie of from.cookies.getAll()) redirect.cookies.set(cookie);
  const cacheControl = from.headers.get('cache-control');
  if (cacheControl) redirect.headers.set('cache-control', cacheControl);
  return redirect;
}
