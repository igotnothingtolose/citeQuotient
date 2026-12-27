/**
 * Which pages need a session, and where people may be sent after signing in.
 */

/** Pages anyone may open. Everything else needs a session; API routes check their own. */
const PUBLIC_PAGES = new Set([
  '/sign-in',
  '/sign-up',
  '/forgot-password',
  '/terms',
  '/privacy',
  '/refunds',
  '/contact',
  '/pricing',
  // The page fetcher's user agent links here, for site owners who find it in their logs (SP-25).
  '/bot',
]);

/**
 * Email links and the Google callback arrive before there is a session; an invite link says what
 * to do to accept it, signed in or not; a client opens shared evidence (step 09 section 4.4), a
 * prospect an audit report (step 10 section 4.5), and a client its report, its live view or the way out
 * of its emails (step 13; F6-10, F6-12, F6-14) without an account; the PDF service opens the invoice it
 * is printing (step 15 section 4.3).
 */
const PUBLIC_PREFIXES = ['/auth/', '/invite/', '/e/', '/a/', '/r/', '/live/', '/u/', '/i/'];

/** Pages only for people who are signed out; signed-in people go to the app instead. */
export const SIGNED_OUT_PAGES = new Set(['/sign-in', '/sign-up', '/forgot-password']);

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PAGES.has(pathname) || PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

const BASE = 'http://next.invalid';

/**
 * A path inside this app to go to after signing in, or `fallback`. Only same-site paths are
 * accepted (no other host, scheme or protocol-relative URL), so the `next` parameter cannot send
 * people to another site; sign-in pages and email-link handlers are refused, to avoid loops.
 */
export function safeNextPath(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string' || raw === '' || raw.length > 512) return fallback;
  // Backslashes and control characters can make browsers read a path as another host.
  if (!raw.startsWith('/') || raw.startsWith('//') || /[\\\p{Cc}]/u.test(raw)) return fallback;
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE) return fallback;
  if (SIGNED_OUT_PAGES.has(url.pathname) || url.pathname.startsWith('/auth/')) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in page, remembering where the person was going. */
export function signInUrl(next: string): string {
  const path = safeNextPath(next);
  return path === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(path)}`;
}
