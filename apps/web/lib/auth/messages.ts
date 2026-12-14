/**
 * What people see when signing in goes wrong. Messages never say whether an account exists for an
 * address, so the forms cannot be used to find out who has an account.
 */

export const MESSAGES = {
  unavailable: 'We could not do that just now. Try again in a minute.',
  invalidEmail: 'Enter a valid email address.',
  enterEmailAndPassword: 'Enter your email and your password.',
  wrongPassword: 'That email and password do not match. Try again, or email yourself a sign-in link.',
  unconfirmed: 'Confirm your email address first, with the link we sent when you signed up.',
  emailJustSent: 'We have just sent you an email. Wait a minute before asking for another.',
  linkExpired: 'This link has expired or has already been used. Ask for a new one.',
  weakPassword: 'Choose a password of at least 8 characters.',
  samePassword: 'Choose a password you have not used here before.',
  signUpsClosed: 'New accounts cannot be created right now.',
  methodUnavailable: 'This way of signing in is not available here.',
  googleFailed: 'Signing in with Google did not finish. Try again, or use your email.',
  callbackFailed:
    'Signing in did not finish: the link may have expired, or Google sign-in was cancelled. Try again.',
  sessionExpired: 'Your session has ended. Sign in again.',
} as const;

export function tooManyAttempts(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}

/** The message for an error from Supabase Auth, by its error code. */
export function messageFor(error: { readonly code?: string; readonly name?: string }): string {
  switch (error.code) {
    case 'invalid_credentials':
      return MESSAGES.wrongPassword;
    case 'email_not_confirmed':
      return MESSAGES.unconfirmed;
    case 'over_email_send_rate_limit':
      return MESSAGES.emailJustSent;
    case 'over_request_rate_limit':
      return tooManyAttempts(5 * 60);
    case 'otp_expired':
    case 'flow_state_expired':
    case 'flow_state_not_found':
    case 'bad_code_verifier':
      return MESSAGES.linkExpired;
    case 'weak_password':
      return MESSAGES.weakPassword;
    case 'same_password':
      return MESSAGES.samePassword;
    case 'signup_disabled':
      return MESSAGES.signUpsClosed;
    case 'email_address_invalid':
    case 'validation_failed':
      return MESSAGES.invalidEmail;
    case 'provider_disabled':
    case 'email_provider_disabled':
    case 'oauth_provider_not_supported':
      return MESSAGES.methodUnavailable;
    case 'session_not_found':
    case 'session_expired':
    case 'refresh_token_not_found':
      return MESSAGES.sessionExpired;
    default:
      return error.name === 'AuthSessionMissingError' ? MESSAGES.sessionExpired : MESSAGES.unavailable;
  }
}
