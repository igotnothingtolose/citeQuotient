/*
 * The read-only evidence route (step 09 section 4.4; F3-10): a client opens one answer of a project
 * at /e/{token}/{link} without signing in, under a client link that step 13's reports and live
 * client view hold. The token is 32 random bytes in base64url, of which the database keeps only the
 * SHA-256 (S03-04), so a token is checked by shared_evidence, never compared here.
 */

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** A client link token as issued; anything else is not looked up at all. */
export function isClientLinkToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN.test(value);
}

/** The path a report or the live client view links to for one answer. */
export function sharedEvidencePath(token: string, linkId: string): string {
  return `/e/${encodeURIComponent(token)}/${encodeURIComponent(linkId)}`;
}
