/**
 * What the web app knows about the visitor's request: their IP address, for the per-IP sign-in
 * limits, and the address this deployment is served at, for links back to it.
 */

/**
 * The visitor's IP address. Vercel sets x-forwarded-for to the address the request came from and
 * overwrites any value the visitor sent, so it cannot be spoofed there. Locally there is no proxy
 * and every request shares one bucket.
 */
export function clientIpFrom(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || headers.get('x-real-ip')?.trim() || 'unknown';
}

/**
 * This deployment's origin, such as https://staging.example.com or http://localhost:3000. Supabase
 * accepts a link back to the app only if it is on the project's allow-list, so a forged Host header
 * cannot send anyone elsewhere.
 */
export function originFrom(headers: Headers): string {
  const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? 'localhost:3000';
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = headers.get('x-forwarded-proto') ?? (local ? 'http' : 'https');
  return `${proto}://${host}`;
}
