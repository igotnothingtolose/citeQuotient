import type { SignUpField } from '../../lib/auth/flows';

/**
 * What each sign-in form shows after its Server Action answers. Every form starts from `{}`.
 * (A 'use server' file may export only async functions, so these live here.)
 */

export interface LinkFormState {
  readonly sentTo?: string;
  readonly error?: string;
  /** What was typed, shown again after an error. */
  readonly email?: string;
}

export interface PasswordFormState {
  readonly error?: string;
  readonly email?: string;
  /** The account exists but its email address is not confirmed yet: offer to resend the link. */
  readonly unconfirmed?: boolean;
}

export interface SentState {
  readonly sentTo?: string;
  readonly error?: string;
}

export interface ErrorState {
  readonly error?: string;
}

export interface SignUpState {
  readonly sent?: { readonly email: string; readonly method: 'password' | 'link' };
  readonly error?: string;
  readonly fields?: Partial<Record<SignUpField, string>>;
  readonly values?: { readonly name: string; readonly email: string };
}
