import { describe, expect, it } from 'vitest';
import { MESSAGES, messageFor, tooManyAttempts } from '../../lib/auth/messages';

describe('messageFor', () => {
  it('turns Supabase Auth error codes into plain messages', () => {
    expect(messageFor({ code: 'invalid_credentials' })).toBe(MESSAGES.wrongPassword);
    expect(messageFor({ code: 'email_not_confirmed' })).toBe(MESSAGES.unconfirmed);
    expect(messageFor({ code: 'over_email_send_rate_limit' })).toBe(MESSAGES.emailJustSent);
    expect(messageFor({ code: 'otp_expired' })).toBe(MESSAGES.linkExpired);
    expect(messageFor({ code: 'flow_state_expired' })).toBe(MESSAGES.linkExpired);
    expect(messageFor({ code: 'weak_password' })).toBe(MESSAGES.weakPassword);
    expect(messageFor({ code: 'provider_disabled' })).toBe(MESSAGES.methodUnavailable);
    expect(messageFor({ code: 'over_request_rate_limit' })).toBe(tooManyAttempts(300));
  });

  it('never passes on an unknown error as it came', () => {
    expect(messageFor({ code: 'unexpected_failure' })).toBe(MESSAGES.unavailable);
    expect(messageFor({})).toBe(MESSAGES.unavailable);
    expect(messageFor({ name: 'AuthSessionMissingError' })).toBe(MESSAGES.sessionExpired);
  });

  it('never says whether an account exists for an address', () => {
    for (const message of Object.values(MESSAGES)) {
      expect(message).not.toMatch(
        /no account|not registered|does not exist|already (registered|exists)|user not found/i,
      );
    }
  });
});

describe('tooManyAttempts', () => {
  it('rounds the wait up to whole minutes', () => {
    expect(tooManyAttempts(1)).toBe('Too many attempts. Try again in 1 minute.');
    expect(tooManyAttempts(61)).toBe('Too many attempts. Try again in 2 minutes.');
  });
});
