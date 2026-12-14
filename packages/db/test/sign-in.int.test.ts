import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  inRolledBackTransaction,
  sha256Hex,
  type TestUser,
  type Tx,
} from './support';

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

/** Creates an account the way Supabase Auth does on sign-up, with the form's user metadata. */
async function signUp(tx: Tx, metadata: unknown): Promise<TestUser> {
  const user = { id: randomUUID(), email: `signup.${randomUUID().slice(0, 8)}@example.com` };
  await tx`insert into auth.users (id, email, aud, role, raw_user_meta_data)
           values (${user.id}, ${user.email}, 'authenticated', 'authenticated', ${tx.json(metadata as postgres.JSONValue)})`;
  return user;
}

const consentsOf = (tx: Tx, user: TestUser) =>
  tx<{ document: string; version: string }[]>`
    select document, version from public.consents where user_id = ${user.id} order by document`;

describe('consent given at sign-up (SP-33, decision S03-15)', () => {
  it('stores the versions the sign-up form sent, for that person', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const priya = await signUp(tx, {
        full_name: 'Priya Nair',
        consent: { terms: '2026-12-14', privacy: '2026-12-14' },
      });
      expect(await consentsOf(tx, priya)).toEqual([
        { document: 'terms', version: '2026-12-14' },
        { document: 'privacy', version: '2026-12-14' },
      ]);
      const own = await asUser(tx, priya, (as) => as`select document, version from public.consents`);
      expect(own).toHaveLength(2);
    });
  });

  it('records nothing for accounts made without the form (Google, or the seed)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const google = await signUp(tx, {
        full_name: 'Tom Hargreaves',
        avatar_url: 'https://example.com/a.png',
      });
      expect(await consentsOf(tx, google)).toEqual([]);
      expect(await consentsOf(tx, await createUser(tx, 'plain'))).toEqual([]);
    });
  });

  it('skips malformed consent instead of failing the sign-up', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const asText = await signUp(tx, { consent: 'yes' });
      const badVersions = await signUp(tx, {
        consent: { terms: "2026-12-14'); drop table public.consents; --", privacy: 7, other: '2026-12-14' },
      });
      const termsOnly = await signUp(tx, { consent: { terms: '2026-12-14' } });
      expect(await consentsOf(tx, asText)).toEqual([]);
      expect(await consentsOf(tx, badVersions)).toEqual([]);
      expect(await consentsOf(tx, termsOnly)).toEqual([{ document: 'terms', version: '2026-12-14' }]);
    });
  });
});

describe('record_auth_attempt: app-level sign-in limits (SP-32, decision S03-14)', () => {
  const bucket = (action: string, kind: 'ip' | 'email') => `${action}:${kind}:${sha256Hex(randomUUID())}`;
  const attempt = (tx: Tx, key: string, windowSeconds = 900) =>
    asAnon(
      tx,
      (as) =>
        as<{ attempts: number; window_ends_at: Date }[]>`
          select attempts, window_ends_at from public.record_auth_attempt(${key}, ${windowSeconds})`,
    ).then((rows) => rows[0]!);

  it('counts attempts per bucket within one window, with the anonymous key', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const ip = bucket('password', 'ip');
      const email = bucket('password', 'email');
      const first = await attempt(tx, ip);
      expect(first.attempts).toBe(1);
      expect(first.window_ends_at.getTime() - Date.now()).toBeGreaterThan(890_000);
      expect((await attempt(tx, ip)).attempts).toBe(2);
      const third = await attempt(tx, ip);
      expect(third).toEqual({ attempts: 3, window_ends_at: first.window_ends_at });
      expect((await attempt(tx, email)).attempts).toBe(1);
      expect((await attempt(tx, bucket('email-link', 'ip'))).attempts).toBe(1);
    });
  });

  it('starts a new window once the old one has ended', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const key = bucket('email-link', 'email');
      await attempt(tx, key);
      await attempt(tx, key);
      await tx`update private.auth_attempts set resets_at = now() - interval '1 second' where bucket = ${key}`;
      const fresh = await attempt(tx, key, 3600);
      expect(fresh.attempts).toBe(1);
      expect(fresh.window_ends_at.getTime() - Date.now()).toBeGreaterThan(3_590_000);
    });
  });

  it('accepts only hashed keys and sensible windows', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const refusals = [
        ['password:email:priya@northlight.example', 900],
        [`password:email:${sha256Hex('x').toUpperCase()}`, 900],
        [`password:email:${sha256Hex('x').slice(1)}`, 900],
        [`password:phone:${sha256Hex('x')}`, 900],
        [`:ip:${sha256Hex('x')}`, 900],
        [bucket('password', 'ip'), 59],
        [bucket('password', 'ip'), 86_401],
      ] as const;
      for (const [key, windowSeconds] of refusals) {
        await expect(attempt(tx, key, windowSeconds), key).rejects.toMatchObject({ code: '22023' });
      }
    });
  });

  it('keeps the counts themselves out of reach of the API roles', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const user = await createUser(tx, 'curious');
      await attempt(tx, bucket('oauth', 'ip'));
      await expect(asAnon(tx, (as) => as`select * from private.auth_attempts`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(asUser(tx, user, (as) => as`select * from private.auth_attempts`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(asUser(tx, user, (as) => as`delete from private.auth_attempts`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('clears finished windows as it goes, so the table stays small', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await tx`delete from private.auth_attempts`;
      const finished = Array.from({ length: 30 }, () => ({
        bucket: bucket('password', 'ip'),
        hits: 3,
        resets_at: new Date(Date.now() - 60_000),
      }));
      await tx`insert into private.auth_attempts ${tx(finished, 'bucket', 'hits', 'resets_at')}`;
      await attempt(tx, bucket('password', 'email'));
      const [left] = await tx<{ finished: number; running: number }[]>`
        select count(*) filter (where resets_at <= now())::int as finished,
               count(*) filter (where resets_at > now())::int as running
        from private.auth_attempts`;
      expect(left).toEqual({ finished: 10, running: 1 });
    });
  });
});
