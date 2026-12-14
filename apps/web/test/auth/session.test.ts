import { LEGAL_VERSIONS } from '@cq/config/legal';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSupabase, type FakeSupabase } from './fake-supabase';

const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/supabase/server', () => server);

const { getSessionUser, requireConsentedUser, requireUser } = await import('../../lib/auth/session');

let fake: FakeSupabase;

/** Where a redirect() call was sending the person. */
async function redirectedTo(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest !== 'string' || !digest.startsWith('NEXT_REDIRECT;')) throw new Error('did not redirect');
  return digest.split(';')[2] ?? '';
}

describe('session helpers', () => {
  beforeEach(() => {
    fake = fakeSupabase();
    server.createClient.mockResolvedValue(fake.client);
  });

  it('reads the person from their verified access token', async () => {
    fake.state.claims = {
      sub: 'user-1',
      email: 'asha@example.com',
      user_metadata: { full_name: ' Asha Rao ' },
    };
    await expect(getSessionUser()).resolves.toEqual({
      id: 'user-1',
      email: 'asha@example.com',
      name: 'Asha Rao',
    });
    fake.state.claims = { sub: 'user-2', email: 'ravi@example.com', user_metadata: {} };
    await expect(getSessionUser()).resolves.toEqual({ id: 'user-2', email: 'ravi@example.com', name: null });
  });

  it('has no person without a session', async () => {
    await expect(getSessionUser()).resolves.toBeNull();
  });

  it('sends signed-out visitors to sign-in, remembering the page', async () => {
    await expect(redirectedTo(requireUser('/projects/7'))).resolves.toBe('/sign-in?next=%2Fprojects%2F7');
  });

  it('sends people who have not agreed to the current terms to the consent page (SP-33)', async () => {
    fake.state.claims = { sub: 'user-1', email: 'asha@example.com' };
    await expect(redirectedTo(requireConsentedUser('/projects/7'))).resolves.toBe(
      '/consent?next=%2Fprojects%2F7',
    );
    await expect(redirectedTo(requireConsentedUser('/'))).resolves.toBe('/consent');
  });

  it('lets people who have agreed through', async () => {
    fake.state.claims = { sub: 'user-1', email: 'asha@example.com' };
    fake.state.consents = [
      { document: 'terms', version: LEGAL_VERSIONS.terms },
      { document: 'privacy', version: LEGAL_VERSIONS.privacy },
    ];
    await expect(requireConsentedUser('/')).resolves.toMatchObject({ id: 'user-1' });
  });
});
