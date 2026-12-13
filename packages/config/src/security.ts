import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Compares a token sent by a caller with the expected one in constant time.
 * Both sides are hashed first so their lengths never leak. A missing token never matches.
 */
export function tokensMatch(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * The Sentry test-error routes exist only to prove error reporting works (step 01 section 8).
 * They answer only when TEST_ROUTES_TOKEN is set and the caller sends the same token.
 */
export function testRouteAllowed(
  env: { readonly TEST_ROUTES_TOKEN?: string | undefined },
  provided: string | null | undefined,
): boolean {
  return tokensMatch(provided, env.TEST_ROUTES_TOKEN);
}
