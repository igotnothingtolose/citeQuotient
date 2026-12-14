import { LEGAL_VERSIONS } from '@cq/config/legal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONSENT_REQUIRED,
  SIGN_UP_PROBLEMS,
  exchangeCode,
  missingConsents,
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
import { MESSAGES } from '../../lib/auth/messages';
import { GOOGLE_URL, fakeSupabase, type FakeSupabase } from './fake-supabase';

const CALLBACK = 'http://localhost:3000/auth/callback';
const fail = (code: string) => ({ data: null, error: { code, message: code } });

let fake: FakeSupabase;
let ctx: AuthContext;

beforeEach(() => {
  fake = fakeSupabase();
  ctx = { supabase: fake.client, ip: '203.0.113.7', origin: 'http://localhost:3000' };
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('passwordSignIn', () => {
  it('signs in with a lower-cased address after counting the attempt', async () => {
    await expect(
      passwordSignIn(ctx, { email: ' Asha@Example.com', password: 'correct horse' }),
    ).resolves.toEqual({
      ok: true,
    });
    expect(fake.rpc).toHaveBeenCalledTimes(2);
    expect(fake.auth.signInWithPassword).toHaveBeenCalledWith({
      email: 'asha@example.com',
      password: 'correct horse',
    });
  });

  it('asks for both fields before touching Supabase', async () => {
    await expect(passwordSignIn(ctx, { email: 'asha@example.com', password: '' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.enterEmailAndPassword,
    });
    expect(fake.rpc).not.toHaveBeenCalled();
    expect(fake.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it('refuses attempts over the limit without asking Supabase (SP-32)', async () => {
    fake.state.attempts = 11;
    const result = await passwordSignIn(ctx, { email: 'asha@example.com', password: 'x' });
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^Too many attempts/) as unknown,
    });
    expect(fake.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it('refuses when the attempt cannot be counted', async () => {
    fake.state.rpcError = { message: 'down' };
    await expect(passwordSignIn(ctx, { email: 'asha@example.com', password: 'x' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.unavailable,
    });
    expect(fake.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it('says the same thing for a wrong password and an unknown address', async () => {
    fake.auth.signInWithPassword.mockResolvedValueOnce(fail('invalid_credentials'));
    await expect(passwordSignIn(ctx, { email: 'asha@example.com', password: 'x' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.wrongPassword,
    });
  });

  it('points an unconfirmed account to its confirmation link', async () => {
    fake.auth.signInWithPassword.mockResolvedValueOnce(fail('email_not_confirmed'));
    await expect(passwordSignIn(ctx, { email: 'asha@example.com', password: 'x' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.unconfirmed,
      unconfirmed: true,
    });
  });
});

describe('sendSignInLink', () => {
  it('emails a link back to this app, creating the account if there is none', async () => {
    await expect(sendSignInLink(ctx, { email: 'asha@example.com' })).resolves.toEqual({
      ok: true,
      email: 'asha@example.com',
    });
    expect(fake.auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'asha@example.com',
      options: { shouldCreateUser: true, emailRedirectTo: CALLBACK },
    });
  });

  it('refuses an invalid address and maps Supabase errors', async () => {
    await expect(sendSignInLink(ctx, { email: 'asha' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.invalidEmail,
    });
    fake.auth.signInWithOtp.mockResolvedValueOnce(fail('over_email_send_rate_limit'));
    await expect(sendSignInLink(ctx, { email: 'asha@example.com' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.emailJustSent,
    });
  });
});

describe('signUp', () => {
  const valid = { name: ' Asha  Rao ', email: 'Asha@Example.com', password: 'correct horse', consent: 'yes' };

  it('creates a password account with the name and the consent versions in its metadata (SP-33)', async () => {
    await expect(signUp(ctx, valid)).resolves.toEqual({
      ok: true,
      email: 'asha@example.com',
      method: 'password',
    });
    expect(fake.auth.signUp).toHaveBeenCalledWith({
      email: 'asha@example.com',
      password: 'correct horse',
      options: { data: { full_name: 'Asha Rao', consent: { ...LEGAL_VERSIONS } }, emailRedirectTo: CALLBACK },
    });
  });

  it('creates a link-only account when the password is left empty', async () => {
    await expect(signUp(ctx, { ...valid, password: '' })).resolves.toEqual({
      ok: true,
      email: 'asha@example.com',
      method: 'link',
    });
    expect(fake.auth.signUp).not.toHaveBeenCalled();
    expect(fake.auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'asha@example.com',
      options: {
        shouldCreateUser: true,
        data: { full_name: 'Asha Rao', consent: { ...LEGAL_VERSIONS } },
        emailRedirectTo: CALLBACK,
      },
    });
  });

  it('answers a taken address exactly like a new one, whichever way Auth reports it', async () => {
    fake.auth.signUp.mockResolvedValueOnce(fail('user_already_exists'));
    await expect(signUp(ctx, valid)).resolves.toEqual({
      ok: true,
      email: 'asha@example.com',
      method: 'password',
    });
    fake.auth.signUp.mockResolvedValueOnce(fail('over_email_send_rate_limit'));
    await expect(signUp(ctx, valid)).resolves.toEqual({ ok: false, error: MESSAGES.emailJustSent });
  });

  it('marks every field that needs fixing, without calling Supabase', async () => {
    const result = await signUp(ctx, { name: ' ', email: 'asha', password: 'short', consent: null });
    expect(result).toEqual({
      ok: false,
      error: 'Check the fields marked below.',
      fields: {
        name: SIGN_UP_PROBLEMS.name,
        email: SIGN_UP_PROBLEMS.email,
        password: SIGN_UP_PROBLEMS.passwordShort,
        consent: SIGN_UP_PROBLEMS.consent,
      },
    });
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('will not create an account without consent (SP-33)', async () => {
    const result = await signUp(ctx, { ...valid, consent: 'no' });
    expect(result).toMatchObject({ ok: false, fields: { consent: SIGN_UP_PROBLEMS.consent } });
    expect(fake.auth.signUp).not.toHaveBeenCalled();
  });

  it('refuses passwords past 72 bytes', async () => {
    const result = await signUp(ctx, { ...valid, password: 'a'.repeat(73) });
    expect(result).toMatchObject({ ok: false, fields: { password: SIGN_UP_PROBLEMS.passwordLong } });
  });
});

describe('resendConfirmation and requestPasswordReset', () => {
  it('resend the sign-up confirmation link', async () => {
    await expect(resendConfirmation(ctx, { email: 'asha@example.com' })).resolves.toEqual({
      ok: true,
      email: 'asha@example.com',
    });
    expect(fake.auth.resend).toHaveBeenCalledWith({
      type: 'signup',
      email: 'asha@example.com',
      options: { emailRedirectTo: CALLBACK },
    });
  });

  it('email a password-reset link', async () => {
    await expect(requestPasswordReset(ctx, { email: 'asha@example.com' })).resolves.toEqual({
      ok: true,
      email: 'asha@example.com',
    });
    expect(fake.auth.resetPasswordForEmail).toHaveBeenCalledWith('asha@example.com', {
      redirectTo: CALLBACK,
    });
  });
});

describe('setNewPassword', () => {
  it('checks the length, then saves it', async () => {
    await expect(setNewPassword(fake.client, { password: 'short' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.weakPassword,
    });
    expect(fake.auth.updateUser).not.toHaveBeenCalled();
    await expect(setNewPassword(fake.client, { password: 'correct horse' })).resolves.toEqual({ ok: true });
    expect(fake.auth.updateUser).toHaveBeenCalledWith({ password: 'correct horse' });
  });

  it('explains a reused password', async () => {
    fake.auth.updateUser.mockResolvedValueOnce(fail('same_password'));
    await expect(setNewPassword(fake.client, { password: 'correct horse' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.samePassword,
    });
  });
});

describe('verifyEmailLink', () => {
  it('checks the token from the email and says whether it was a password reset', async () => {
    await expect(verifyEmailLink(fake.client, { tokenHash: 'pkce_abc123', type: 'email' })).resolves.toEqual({
      ok: true,
      recovery: false,
    });
    expect(fake.auth.verifyOtp).toHaveBeenCalledWith({ token_hash: 'pkce_abc123', type: 'email' });
    await expect(
      verifyEmailLink(fake.client, { tokenHash: 'pkce_abc123', type: 'recovery' }),
    ).resolves.toEqual({
      ok: true,
      recovery: true,
    });
  });

  it('refuses malformed links without calling Supabase', async () => {
    for (const input of [
      { tokenHash: '', type: 'email' },
      { tokenHash: 'abc<script>', type: 'email' },
      { tokenHash: 'pkce_abc123', type: 'invite' },
      { tokenHash: null, type: null },
    ]) {
      await expect(verifyEmailLink(fake.client, input)).resolves.toEqual({
        ok: false,
        error: MESSAGES.linkExpired,
      });
    }
    expect(fake.auth.verifyOtp).not.toHaveBeenCalled();
  });

  it('explains an expired or used link', async () => {
    fake.auth.verifyOtp.mockResolvedValueOnce(fail('otp_expired'));
    await expect(verifyEmailLink(fake.client, { tokenHash: 'pkce_abc123', type: 'email' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.linkExpired,
    });
  });
});

describe('Google', () => {
  it('starts the Google sign-in and returns where to send the visitor', async () => {
    await expect(startGoogleSignIn(ctx)).resolves.toEqual({ ok: true, url: GOOGLE_URL });
    expect(fake.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: CALLBACK, skipBrowserRedirect: true },
    });
  });

  it('explains when Google sign-in is off for the project', async () => {
    fake.auth.signInWithOAuth.mockResolvedValueOnce({
      data: { provider: 'google', url: null },
      error: { code: 'provider_disabled', message: 'disabled' },
    });
    await expect(startGoogleSignIn(ctx)).resolves.toEqual({ ok: false, error: MESSAGES.methodUnavailable });
  });

  it('finishes with the code Google sends back', async () => {
    await expect(exchangeCode(fake.client, 'code-1')).resolves.toEqual({ ok: true });
    expect(fake.auth.exchangeCodeForSession).toHaveBeenCalledWith('code-1');
    await expect(exchangeCode(fake.client, null)).resolves.toEqual({
      ok: false,
      error: MESSAGES.googleFailed,
    });
  });
});

describe('consent (SP-33)', () => {
  it('lists the documents whose current version has not been agreed to', async () => {
    fake.state.consents = [{ document: 'terms', version: LEGAL_VERSIONS.terms }];
    await expect(missingConsents(fake.client)).resolves.toEqual(['privacy']);
    fake.state.consents.push({ document: 'privacy', version: LEGAL_VERSIONS.privacy });
    await expect(missingConsents(fake.client)).resolves.toEqual([]);
  });

  it('treats an older version as not agreed', async () => {
    fake.state.consents = [
      { document: 'terms', version: '2000-01-01' },
      { document: 'privacy', version: LEGAL_VERSIONS.privacy },
    ];
    await expect(missingConsents(fake.client)).resolves.toEqual(['terms']);
  });

  it('records only the missing documents, once the box is ticked', async () => {
    await expect(recordConsent(fake.client, { agreed: null })).resolves.toEqual({
      ok: false,
      error: CONSENT_REQUIRED,
    });
    expect(fake.inserted).toEqual([]);

    fake.state.consents = [{ document: 'terms', version: LEGAL_VERSIONS.terms }];
    await expect(recordConsent(fake.client, { agreed: 'yes' })).resolves.toEqual({ ok: true });
    expect(fake.inserted).toEqual([[{ document: 'privacy', version: LEGAL_VERSIONS.privacy }]]);
  });

  it('accepts a consent another tab recorded a moment earlier', async () => {
    fake.state.insertError = { code: '23505', message: 'duplicate key' };
    await expect(recordConsent(fake.client, { agreed: 'yes' })).resolves.toEqual({ ok: true });
    fake.state.insertError = { code: '42501', message: 'denied' };
    await expect(recordConsent(fake.client, { agreed: 'yes' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.unavailable,
    });
  });

  it('throws when consents cannot be read, rather than guess', async () => {
    fake.state.readError = { message: 'down' };
    await expect(missingConsents(fake.client)).rejects.toThrow(/Could not read consents/);
  });
});
