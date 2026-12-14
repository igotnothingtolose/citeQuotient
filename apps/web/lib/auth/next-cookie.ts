import { cookies } from 'next/headers';
import { safeNextPath } from './paths';

/**
 * Where to go after an email link or Google brings the person back. Our email links carry no
 * destination (they must work in any browser), so the page that asked for the link remembers it in
 * a short-lived cookie; a link opened in another browser lands on the app's home page instead.
 */
const NEXT_COOKIE = 'cq-next';

export async function rememberNext(next: unknown): Promise<void> {
  const store = await cookies();
  const path = safeNextPath(next);
  if (path === '/') {
    store.delete(NEXT_COOKIE);
    return;
  }
  store.set(NEXT_COOKIE, path, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    // As long as an email link lasts (otp_expiry, decision S03-16).
    maxAge: 15 * 60,
  });
}

/** The remembered destination, or the home page; the cookie is used once. */
export async function takeNext(): Promise<string> {
  const store = await cookies();
  const value = store.get(NEXT_COOKIE)?.value;
  if (value !== undefined) store.delete(NEXT_COOKIE);
  return safeNextPath(value);
}
