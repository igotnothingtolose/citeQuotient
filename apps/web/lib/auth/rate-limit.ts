import { createHash } from 'node:crypto';
import type { AppSupabase } from '../supabase/server';

/**
 * App-level limits on sign-in and email-link requests, per IP address and per email address
 * (SP-32, step 03 section 4.1, decision S03-14), and on invite emails (decision S03-19). Supabase Auth's own limits stay on as well, but
 * Auth sees the web server's address rather than the visitor's, so these are the per-visitor ones.
 * The counts live in the database (`record_auth_attempt`), keyed by SHA-256 hashes of the address.
 */

export type AuthAction = 'password' | 'email-link' | 'oauth' | 'invite';

export interface Limit {
  /** Attempts allowed in one window; the next one is refused until the window ends. */
  readonly max: number;
  readonly windowSeconds: number;
}

export const AUTH_LIMITS: Readonly<Record<AuthAction, { ip: Limit; email?: Limit }>> = {
  // Password guesses: an office behind one address still has room; a stuffing run does not.
  password: { ip: { max: 30, windowSeconds: 15 * 60 }, email: { max: 10, windowSeconds: 15 * 60 } },
  // Magic links, sign-up confirmations and password resets each send an email.
  'email-link': { ip: { max: 20, windowSeconds: 60 * 60 }, email: { max: 5, windowSeconds: 60 * 60 } },
  oauth: { ip: { max: 30, windowSeconds: 15 * 60 } },
  // Invite emails, counted per inviter's address (decision S03-19): a busy agency onboarding its
  // team has room; an account sending our emails to strangers does not.
  invite: { ip: { max: 100, windowSeconds: 60 * 60 }, email: { max: 50, windowSeconds: 60 * 60 } },
};

export interface Visitor {
  readonly ip: string;
  /** Lower-cased already; absent for Google sign-in, which names no address up front. */
  readonly email?: string;
}

export type LimitResult = { readonly ok: true } | { readonly ok: false; readonly retryAfterSeconds: number };

export function bucketFor(action: AuthAction, kind: 'ip' | 'email', value: string): string {
  const key = kind === 'email' ? value.trim().toLowerCase() : value.trim();
  return `${action}:${kind}:${createHash('sha256').update(key).digest('hex')}`;
}

/**
 * Counts this attempt against the visitor's IP address and, when given, their email address, and
 * says whether it is within both limits. Throws when the count cannot be made, so callers refuse
 * the attempt rather than let it through unlimited.
 */
export async function checkAuthLimit(
  supabase: AppSupabase,
  action: AuthAction,
  visitor: Visitor,
  now: number = Date.now(),
): Promise<LimitResult> {
  const limits = AUTH_LIMITS[action];
  const checks: Array<[bucket: string, limit: Limit]> = [[bucketFor(action, 'ip', visitor.ip), limits.ip]];
  if (visitor.email !== undefined && limits.email) {
    checks.push([bucketFor(action, 'email', visitor.email), limits.email]);
  }

  let retryAt = 0;
  for (const [bucket, limit] of checks) {
    const { data, error } = await supabase
      .rpc('record_auth_attempt', { p_bucket: bucket, p_window_seconds: limit.windowSeconds })
      .single();
    if (error || !data)
      throw new Error(`Could not count a sign-in attempt: ${error?.message ?? 'no answer'}`);
    if (data.attempts > limit.max) retryAt = Math.max(retryAt, Date.parse(data.window_ends_at));
  }
  if (retryAt === 0) return { ok: true };
  return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now) / 1000)) };
}
