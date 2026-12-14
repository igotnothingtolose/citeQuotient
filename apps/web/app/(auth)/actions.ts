'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  passwordSignIn,
  recordConsent,
  requestPasswordReset,
  resendConfirmation,
  sendSignInLink,
  setNewPassword,
  signUp,
  startGoogleSignIn,
  verifyEmailLink,
  type AuthContext,
} from '../../lib/auth/flows';
import { text } from '../../lib/auth/input';
import { MESSAGES } from '../../lib/auth/messages';
import { rememberNext, takeNext } from '../../lib/auth/next-cookie';
import { safeNextPath, signInUrl } from '../../lib/auth/paths';
import { clientIpFrom, originFrom } from '../../lib/auth/request';
import { getSessionUser } from '../../lib/auth/session';
import { createClient } from '../../lib/supabase/server';
import type { ErrorState, LinkFormState, PasswordFormState, SentState, SignUpState } from './states';

/*
 * Server Actions for the sign-in pages. Each one is a public POST endpoint, so each checks its own
 * input and limits (in lib/auth/flows). They never return what Supabase said word for word, only
 * the messages in lib/auth/messages.
 */

async function authContext(): Promise<AuthContext> {
  const requestHeaders = await headers();
  return {
    supabase: await createClient(),
    ip: clientIpFrom(requestHeaders),
    origin: originFrom(requestHeaders),
  };
}

const typed = (formData: FormData, name: string): string => text(formData.get(name)).trim().slice(0, 254);

export async function signInWithPassword(
  _previous: PasswordFormState,
  formData: FormData,
): Promise<PasswordFormState> {
  const result = await passwordSignIn(await authContext(), {
    email: formData.get('email'),
    password: formData.get('password'),
  });
  if (!result.ok)
    return { error: result.error, email: typed(formData, 'email'), unconfirmed: result.unconfirmed };
  redirect(safeNextPath(formData.get('next')));
}

export async function emailSignInLink(_previous: LinkFormState, formData: FormData): Promise<LinkFormState> {
  const result = await sendSignInLink(await authContext(), { email: formData.get('email') });
  if (!result.ok) return { error: result.error, email: typed(formData, 'email') };
  await rememberNext(formData.get('next'));
  return { sentTo: result.email };
}

export async function resendConfirmationEmail(_previous: SentState, formData: FormData): Promise<SentState> {
  const result = await resendConfirmation(await authContext(), { email: formData.get('email') });
  return result.ok ? { sentTo: result.email } : { error: result.error };
}

export async function continueWithGoogle(_previous: ErrorState, formData: FormData): Promise<ErrorState> {
  const result = await startGoogleSignIn(await authContext());
  if (!result.ok) return { error: result.error };
  await rememberNext(formData.get('next'));
  redirect(result.url);
}

export async function createAccount(_previous: SignUpState, formData: FormData): Promise<SignUpState> {
  const result = await signUp(await authContext(), {
    name: formData.get('name'),
    email: formData.get('email'),
    password: formData.get('password'),
    consent: formData.get('consent'),
  });
  if (!result.ok) {
    return {
      error: result.error,
      fields: result.fields,
      values: { name: typed(formData, 'name').slice(0, 100), email: typed(formData, 'email') },
    };
  }
  await rememberNext(formData.get('next'));
  return { sent: { email: result.email, method: result.method } };
}

export async function emailPasswordReset(
  _previous: LinkFormState,
  formData: FormData,
): Promise<LinkFormState> {
  const result = await requestPasswordReset(await authContext(), { email: formData.get('email') });
  if (!result.ok) return { error: result.error, email: typed(formData, 'email') };
  // Only for projects still on Supabase's default template, whose link comes back with a code.
  await rememberNext('/reset-password');
  return { sentTo: result.email };
}

export async function saveNewPassword(_previous: ErrorState, formData: FormData): Promise<ErrorState> {
  if (!(await getSessionUser())) return { error: MESSAGES.linkExpired };
  const result = await setNewPassword(await createClient(), { password: formData.get('password') });
  if (!result.ok) return { error: result.error };
  redirect('/');
}

/** The Continue button on /auth/confirm: checks the email link's token and signs the person in. */
export async function confirmEmailLink(_previous: ErrorState, formData: FormData): Promise<ErrorState> {
  const result = await verifyEmailLink(await createClient(), {
    tokenHash: formData.get('token_hash'),
    type: formData.get('type'),
  });
  if (!result.ok) return { error: result.error };
  // Used either way, so a remembered page cannot outlive the link it was meant for.
  const next = await takeNext();
  redirect(result.recovery ? '/reset-password' : next);
}

/** The consent page: records agreement to the current terms and privacy policy (SP-33). */
export async function agreeToTerms(_previous: ErrorState, formData: FormData): Promise<ErrorState> {
  const next = safeNextPath(formData.get('next'));
  if (!(await getSessionUser())) redirect(signInUrl('/consent'));
  let result: Awaited<ReturnType<typeof recordConsent>>;
  try {
    result = await recordConsent(await createClient(), { agreed: formData.get('agree') });
  } catch {
    return { error: MESSAGES.unavailable };
  }
  if (!result.ok) return { error: result.error };
  redirect(next);
}

/** Signs out this browser only; other devices stay signed in. */
export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: 'local' });
  redirect('/sign-in?signed-out=1');
}
