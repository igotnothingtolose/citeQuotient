import type { NextRequest } from 'next/server';
import { updateSession } from './lib/supabase/proxy';

/** Session refresh and sign-in redirects for every page (step 03 section 4.1). */
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Pages only: API routes answer for themselves (401/403, never a redirect), and static files
  // need no session.
  matcher: [
    '/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)',
  ],
};
