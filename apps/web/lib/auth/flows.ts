import { LEGAL_DOCUMENTS, LEGAL_VERSIONS, type LegalDocument } from '@cq/config/legal';
import type { EmailOtpType } from '@supabase/supabase-js';
import type { AppSupabase } from '../supabase/server';
import { parseEmail, parseName, passwordProblem, text } from './input';
import { MESSAGES, messageFor, tooManyAttempts } from './messages';
import { checkAuthLimit, type AuthAction } from './rate-limit';

/**
 * The three ways to sign in (SP-02): Google, a magic link, and email and password with the email
 * confirmed first. Each flow checks its input and the app-level limits, then calls Supabase Auth
 * as the visitor. The Server Actions and Route Handlers are thin wrappers around these, so the
 * flows are tested directly: with a stand-in client in unit tests, and against a real local
 * Supabase in the integration tests.
 */

export interface AuthContext {
  /** A server client bound to the visitor's cookies, so a session it starts is theirs. */
  readonly supabase: AppSupabase;
  /** The visitor's IP address, for the per-IP limits. */
  readonly ip: string;
  /** This deployment's origin, for the links back to it. */
  readonly origin: string;
}

export type Failure = { readonly ok: false; readonly error: string };
type Done<T extends object = object> = { readonly ok: true } & T;

/**
 * Where Supabase sends people back to: Google always, and email links if a project still uses
 * Supabase's default email templates. Ours link to /auth/confirm instead (decision S03-16).
 */
export const callbackUrl = (ctx: AuthContext): string => `${ctx.origin}/auth/callback`;

/** Counts the attempt; a message when it is over a limit or cannot be counted, else null. */
async function overLimit(ctx: AuthContext, action: AuthAction, email?: string): Promise<string | null> {
  try {
    const result = await checkAuthLimit(ctx.supabase, action, { ip: ctx.ip, email });
    return result.ok ? null : tooManyAttempts(result.retryAfterSeconds);
  } catch (error) {
    // Refuse rather than let attempts through uncounted. Logged without the address.
    console.error('Sign-in limit check failed:', error instanceof Error ? error.message : error);
    return MESSAGES.unavailable;
  }
}

// Email and password ------------------------------------------------------------------------------

export async function passwordSignIn(
  ctx: AuthContext,
  input: { email: unknown; password: unknown },
): Promise<Done | (Failure & { readonly unconfirmed?: boolean })> {
  const email = parseEmail(input.email);
  const password = text(input.password);
  if (!email || password === '') return { ok: false, error: MESSAGES.enterEmailAndPassword };
  const refused = await overLimit(ctx, 'password', email);
  if (refused) return { ok: false, error: refused };

  const { error } = await ctx.supabase.auth.signInWithPassword({ email, password });
  if (!error) return { ok: true };
  if (error.code === 'email_not_confirmed')
    return { ok: false, error: MESSAGES.unconfirmed, unconfirmed: true };
  return { ok: false, error: messageFor(error) };
}

export async function resendConfirmation(
  ctx: AuthContext,
  input: { email: unknown },
): Promise<Done<{ email: string }> | Failure> {
  const email = parseEmail(input.email);
  if (!email) return { ok: false, error: MESSAGES.invalidEmail };
  const refused = await overLimit(ctx, 'email-link', email);
  if (refused) return { ok: false, error: refused };

  const { error } = await ctx.supabase.auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: callbackUrl(ctx) },
  });
  return error ? { ok: false, error: messageFor(error) } : { ok: true, email };
}

// Magic link --------------------------------------------------------------------------------------

/**
 * Emails a sign-in link. An address with no account gets one, as Slack and Notion do, so the form
 * never reveals who has an account; such a person agrees to the terms on the consent page.
 */
export async function sendSignInLink(
  ctx: AuthContext,
  input: { email: unknown },
): Promise<Done<{ email: string }> | Failure> {
  const email = parseEmail(input.email);
  if (!email) return { ok: false, error: MESSAGES.invalidEmail };
  const refused = await overLimit(ctx, 'email-link', email);
  if (refused) return { ok: false, error: refused };

  const { error } = await ctx.supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, emailRedirectTo: callbackUrl(ctx) },
  });
  return error ? { ok: false, error: messageFor(error) } : { ok: true, email };
}

// Sign-up -----------------------------------------------------------------------------------------

export type SignUpField = 'name' | 'email' | 'password' | 'consent';

export const SIGN_UP_PROBLEMS = {
  name: 'Enter your name.',
  email: 'Enter a valid work email address.',
  passwordShort: 'Use at least 8 characters, or leave the password empty and sign in with links.',
  passwordLong: 'Use at most 72 characters.',
  consent: 'Agree to the terms and the privacy policy to create your account.',
} as const;

/**
 * Creates an account (step 03 section 4.1). With a password, Supabase emails a link that confirms
 * the address before the first sign-in; without one, it emails a sign-in link, which confirms the
 * address as it signs in. The name, and the versions of the terms and privacy policy the person
 * agreed to, travel as user metadata; the database stores the consent as the account is created
 * (section 4.6, decision S03-15).
 */
export async function signUp(
  ctx: AuthContext,
  input: { name: unknown; email: unknown; password: unknown; consent: unknown },
): Promise<
  | Done<{ email: string; method: 'password' | 'link' }>
  | (Failure & { readonly fields?: Partial<Record<SignUpField, string>> })
> {
  const name = parseName(input.name);
  const email = parseEmail(input.email);
  const password = text(input.password);
  const fields: Partial<Record<SignUpField, string>> = {};
  if (!name) fields.name = SIGN_UP_PROBLEMS.name;
  if (!email) fields.email = SIGN_UP_PROBLEMS.email;
  const problem = password === '' ? null : passwordProblem(password);
  if (problem === 'short') fields.password = SIGN_UP_PROBLEMS.passwordShort;
  if (problem === 'long') fields.password = SIGN_UP_PROBLEMS.passwordLong;
  if (input.consent !== 'yes') fields.consent = SIGN_UP_PROBLEMS.consent;
  if (!name || !email || Object.keys(fields).length > 0) {
    return { ok: false, error: 'Check the fields marked below.', fields };
  }

  const refused = await overLimit(ctx, 'email-link', email);
  if (refused) return { ok: false, error: refused };

  const data = { full_name: name, consent: { ...LEGAL_VERSIONS } };
  const { error } =
    password === ''
      ? await ctx.supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: true, data, emailRedirectTo: callbackUrl(ctx) },
        })
      : await ctx.supabase.auth.signUp({
          email,
          password,
          options: { data, emailRedirectTo: callbackUrl(ctx) },
        });
  // An address that already has an account gets no email and the same answer, so the form does
  // not reveal who has an account. Auth answers a repeat sign-up of a confirmed address with
  // `user_already_exists` whenever a project auto-confirms email or phone sign-ups (the local
  // stack auto-confirms phones by default), and with a dummy success otherwise; both look alike here.
  if (error && error.code !== 'user_already_exists') return { ok: false, error: messageFor(error) };
  return { ok: true, email, method: password === '' ? 'link' : 'password' };
}

// Password reset ----------------------------------------------------------------------------------

export async function requestPasswordReset(
  ctx: AuthContext,
  input: { email: unknown },
): Promise<Done<{ email: string }> | Failure> {
  const email = parseEmail(input.email);
  if (!email) return { ok: false, error: MESSAGES.invalidEmail };
  const refused = await overLimit(ctx, 'email-link', email);
  if (refused) return { ok: false, error: refused };

  const { error } = await ctx.supabase.auth.resetPasswordForEmail(email, { redirectTo: callbackUrl(ctx) });
  return error ? { ok: false, error: messageFor(error) } : { ok: true, email };
}

/** Sets a new password for the signed-in person, who arrived through a reset link. */
export async function setNewPassword(
  supabase: AppSupabase,
  input: { password: unknown },
): Promise<Done | Failure> {
  const password = text(input.password);
  const problem = passwordProblem(password);
  if (problem === 'short') return { ok: false, error: MESSAGES.weakPassword };
  if (problem === 'long') return { ok: false, error: SIGN_UP_PROBLEMS.passwordLong };
  const { error } = await supabase.auth.updateUser({ password });
  return error ? { ok: false, error: messageFor(error) } : { ok: true };
}

// Email links -------------------------------------------------------------------------------------

/** The link types our email templates use; `signup` and `magiclink` are Supabase's older names. */
export const LINK_TYPES = [
  'email',
  'signup',
  'magiclink',
  'recovery',
] as const satisfies readonly EmailOtpType[];
export type LinkType = (typeof LINK_TYPES)[number];

export function parseLinkType(value: unknown): LinkType | null {
  return LINK_TYPES.find((type) => type === value) ?? null;
}

export function parseTokenHash(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,256}$/.test(value) ? value : null;
}

/**
 * Checks the token from an email link and starts the session. It runs when the person presses
 * Continue on /auth/confirm, never on the link's own GET request: mail scanners open links before
 * people do, and would use up a link that worked on opening (decision S03-16).
 */
export async function verifyEmailLink(
  supabase: AppSupabase,
  input: { tokenHash: unknown; type: unknown },
): Promise<Done<{ recovery: boolean }> | Failure> {
  const tokenHash = parseTokenHash(input.tokenHash);
  const type = parseLinkType(input.type);
  if (!tokenHash || !type) return { ok: false, error: MESSAGES.linkExpired };
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
  return error ? { ok: false, error: messageFor(error) } : { ok: true, recovery: type === 'recovery' };
}

// Google ------------------------------------------------------------------------------------------

/** The Google sign-in page to send the visitor to; the code comes back to /auth/callback. */
export async function startGoogleSignIn(ctx: AuthContext): Promise<Done<{ url: string }> | Failure> {
  const refused = await overLimit(ctx, 'oauth');
  if (refused) return { ok: false, error: refused };
  const { data, error } = await ctx.supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: callbackUrl(ctx), skipBrowserRedirect: true },
  });
  if (error || !data.url) return { ok: false, error: error ? messageFor(error) : MESSAGES.unavailable };
  return { ok: true, url: data.url };
}

/** Finishes a sign-in that came back with a code: Google, or a default-template email link. */
export async function exchangeCode(supabase: AppSupabase, code: unknown): Promise<Done | Failure> {
  if (typeof code !== 'string' || code === '' || code.length > 512) {
    return { ok: false, error: MESSAGES.googleFailed };
  }
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  return error ? { ok: false, error: messageFor(error) } : { ok: true };
}

// Consent -----------------------------------------------------------------------------------------

/** The documents whose current version the signed-in person has not agreed to yet (SP-33). */
export async function missingConsents(supabase: AppSupabase): Promise<LegalDocument[]> {
  const versions = [...new Set(LEGAL_DOCUMENTS.map((document) => LEGAL_VERSIONS[document]))];
  const { data, error } = await supabase.from('consents').select('document, version').in('version', versions);
  if (error) throw new Error(`Could not read consents: ${error.message}`);
  return LEGAL_DOCUMENTS.filter(
    (document) => !data.some((row) => row.document === document && row.version === LEGAL_VERSIONS[document]),
  );
}

export const CONSENT_REQUIRED = 'Agree to the terms and the privacy policy to continue.';

/** Records agreement to the current versions, as the signed-in person (consent page). */
export async function recordConsent(
  supabase: AppSupabase,
  input: { agreed: unknown },
): Promise<Done | Failure> {
  if (input.agreed !== 'yes') return { ok: false, error: CONSENT_REQUIRED };
  const missing = await missingConsents(supabase);
  if (missing.length === 0) return { ok: true };
  const { error } = await supabase
    .from('consents')
    .insert(missing.map((document) => ({ document, version: LEGAL_VERSIONS[document] })));
  // 23505: another tab recorded the same consent a moment earlier.
  if (error && error.code !== '23505') return { ok: false, error: MESSAGES.unavailable };
  return { ok: true };
}
