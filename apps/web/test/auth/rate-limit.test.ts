import { describe, expect, it } from 'vitest';
import { AUTH_LIMITS, bucketFor, checkAuthLimit } from '../../lib/auth/rate-limit';
import { fakeSupabase } from './fake-supabase';

// The pattern record_auth_attempt accepts (migration 20261214174207_sign_in.sql).
const DATABASE_BUCKET = /^[a-z]+(-[a-z]+)*:(ip|email):[0-9a-f]{64}$/;

describe('bucketFor', () => {
  it('keys each count by a SHA-256 hash of the address, never the address itself (S03-14)', () => {
    const bucket = bucketFor('password', 'email', ' Asha@Example.com ');
    expect(bucket).toBe(bucketFor('password', 'email', 'asha@example.com'));
    expect(bucket).not.toContain('asha');
    for (const action of ['password', 'email-link', 'oauth'] as const) {
      expect(bucketFor(action, 'ip', '203.0.113.7')).toMatch(DATABASE_BUCKET);
      expect(bucketFor(action, 'email', 'asha@example.com')).toMatch(DATABASE_BUCKET);
    }
  });
});

describe('checkAuthLimit', () => {
  const visitor = { ip: '203.0.113.7', email: 'asha@example.com' };

  it('counts the attempt against the IP address and the email address', async () => {
    const fake = fakeSupabase();
    await expect(checkAuthLimit(fake.client, 'password', visitor)).resolves.toEqual({ ok: true });
    expect(fake.rpc.mock.calls).toEqual([
      ['record_auth_attempt', { p_bucket: bucketFor('password', 'ip', visitor.ip), p_window_seconds: 900 }],
      [
        'record_auth_attempt',
        { p_bucket: bucketFor('password', 'email', visitor.email), p_window_seconds: 900 },
      ],
    ]);
  });

  it('counts Google sign-ins by IP address only', async () => {
    const fake = fakeSupabase();
    await checkAuthLimit(fake.client, 'oauth', visitor);
    expect(fake.rpc).toHaveBeenCalledTimes(1);
  });

  it('allows the limit and refuses the next attempt until its window ends', async () => {
    const fake = fakeSupabase();
    const now = Date.parse('2026-12-14T10:00:00Z');
    fake.state.windowEndsAt = '2026-12-14T10:10:00Z';
    fake.state.attempts = 5; // the email-link limit per address
    await expect(checkAuthLimit(fake.client, 'email-link', visitor, now)).resolves.toEqual({ ok: true });
    fake.state.attempts = 6;
    await expect(checkAuthLimit(fake.client, 'email-link', visitor, now)).resolves.toEqual({
      ok: false,
      retryAfterSeconds: 600,
    });
  });

  it('keeps the limits within what the database accepts', () => {
    for (const limits of Object.values(AUTH_LIMITS)) {
      for (const limit of [limits.ip, limits.email]) {
        if (!limit) continue;
        expect(limit.max).toBeGreaterThan(0);
        expect(limit.windowSeconds).toBeGreaterThanOrEqual(60);
        expect(limit.windowSeconds).toBeLessThanOrEqual(86_400);
      }
    }
  });

  it('throws when the attempt cannot be counted, so the caller refuses it', async () => {
    const fake = fakeSupabase();
    fake.state.rpcError = { message: 'connection refused' };
    await expect(checkAuthLimit(fake.client, 'password', visitor)).rejects.toThrow(/Could not count/);
  });
});
