import { type Mock, vi } from 'vitest';
import type { AppSupabase } from '../../lib/supabase/server';

/**
 * A stand-in for the Supabase client, with just what the sign-in code calls. Each Auth method
 * succeeds unless a test says otherwise; `state` sets what the database calls return.
 */

export interface AuthReply {
  readonly data: Record<string, unknown> | null;
  readonly error: { readonly code?: string; readonly message: string; readonly name?: string } | null;
}

const AUTH_METHODS = [
  'signInWithPassword',
  'signInWithOtp',
  'signUp',
  'resend',
  'resetPasswordForEmail',
  'updateUser',
  'verifyOtp',
  'signInWithOAuth',
  'exchangeCodeForSession',
  'signOut',
  'getClaims',
] as const;
type AuthMethod = (typeof AUTH_METHODS)[number];
export type AuthMock = Mock<(...args: unknown[]) => Promise<AuthReply>>;

export const GOOGLE_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x';

export interface FakeState {
  /** What record_auth_attempt answers for every bucket. */
  attempts: number;
  windowEndsAt: string;
  rpcError: { message: string } | null;
  /** The signed-in person's consent rows. */
  consents: { document: string; version: string }[];
  readError: { message: string } | null;
  insertError: { code: string; message: string } | null;
  /** The verified access token's claims, or null when signed out. */
  claims: Record<string, unknown> | null;
}

export function fakeSupabase() {
  const state: FakeState = {
    attempts: 1,
    windowEndsAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    rpcError: null,
    consents: [],
    readError: null,
    insertError: null,
    claims: null,
  };

  const auth = Object.fromEntries(
    AUTH_METHODS.map((method) => [
      method,
      vi.fn<(...args: unknown[]) => Promise<AuthReply>>(() => Promise.resolve({ data: {}, error: null })),
    ]),
  ) as Record<AuthMethod, AuthMock>;
  auth.signInWithOAuth.mockImplementation(() =>
    Promise.resolve({ data: { provider: 'google', url: GOOGLE_URL }, error: null }),
  );
  auth.getClaims.mockImplementation(() =>
    Promise.resolve(
      state.claims ? { data: { claims: state.claims }, error: null } : { data: null, error: null },
    ),
  );

  const rpc = vi.fn((_name: string, _args: { p_bucket: string; p_window_seconds: number }) => ({
    single: () =>
      Promise.resolve(
        state.rpcError
          ? { data: null, error: state.rpcError }
          : { data: { attempts: state.attempts, window_ends_at: state.windowEndsAt }, error: null },
      ),
  }));

  const inserted: unknown[] = [];
  const from = vi.fn((_table: string) => ({
    select: (_columns: string) => ({
      in: (_column: string, _values: string[]) =>
        Promise.resolve(
          state.readError ? { data: null, error: state.readError } : { data: state.consents, error: null },
        ),
    }),
    insert: (rows: unknown) => {
      inserted.push(rows);
      return Promise.resolve({ error: state.insertError });
    },
  }));

  const client = { auth, rpc, from } as unknown as AppSupabase;
  return { client, auth, rpc, from, state, inserted };
}

export type FakeSupabase = ReturnType<typeof fakeSupabase>;
