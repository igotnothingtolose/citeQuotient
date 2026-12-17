import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LEGAL_VERSIONS } from '@cq/config/legal';
import { createServerClient } from '@supabase/ssr';
import { describe, expect, it } from 'vitest';
import {
  missingConsents,
  passwordSignIn,
  recordConsent,
  requestPasswordReset,
  sendSignInLink,
  setNewPassword,
  signUp,
  verifyEmailLink,
  type AuthContext,
} from '../lib/auth/flows';
import { MESSAGES } from '../lib/auth/messages';
import { checkAuthLimit } from '../lib/auth/rate-limit';
import { googleSignInEnabled } from '../lib/auth/settings';
import type { Database } from '../lib/supabase/database';
import type { AppSupabase } from '../lib/supabase/server';

/*
 * The sign-in flows against the local Supabase (`pnpm db:start`; the Supabase CLI in CI): real
 * Auth, the real database and the local mailbox. Each email our templates produce is read back
 * from the mailbox and its link followed, as a person would (step 03 section 4.1, SP-02, SP-33,
 * decisions S03-14 to S03-16). Every test uses new addresses and its own IP address, so Auth's
 * one-email-a-minute rule and the app's limits never cross between tests.
 */

const rootEnv = fileURLToPath(new URL('../../../.env.local', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const SUPABASE_URL = process.env.SUPABASE_URL?.trim() || 'http://127.0.0.1:24321';
const ANON_KEY = process.env.SUPABASE_ANON_KEY?.trim() ?? '';
const MAILBOX = process.env.MAILPIT_URL?.trim() || 'http://127.0.0.1:24324';
/** config.toml's site_url, where our email links point. */
const SITE = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';

if (!['127.0.0.1', 'localhost'].includes(new URL(SUPABASE_URL).hostname)) {
  throw new Error(
    'SUPABASE_URL does not point at this machine: these tests create accounts, so they run locally only.',
  );
}
if (!ANON_KEY) {
  throw new Error(
    'Set SUPABASE_ANON_KEY in .env.local: `pnpm db:status` prints the local value as ANON_KEY.',
  );
}
// googleSignInEnabled() reads them from the environment, as the app does.
process.env.SUPABASE_URL = SUPABASE_URL;
process.env.SUPABASE_ANON_KEY = ANON_KEY;

/** A browser: a server client over its own cookie jar, as the app makes for each request. */
function browser(): AppSupabase {
  const jar = new Map<string, string>();
  return createServerClient<Database>(SUPABASE_URL, ANON_KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (toSet) => {
        for (const { name, value, options } of toSet) {
          if (value === '' || options.maxAge === 0) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
}

let visitors = 0;
/** A request context from a new IP address, so the app's per-IP limits never cross between tests. */
function visit(supabase: AppSupabase = browser()): AuthContext {
  visitors += 1;
  return { supabase, ip: `198.51.100.${visitors}`, origin: SITE };
}

const newAddress = (label: string) => `${label}-${randomUUID().slice(0, 8)}@web-test.example`;

interface MailSummary {
  readonly ID: string;
  readonly Subject: string;
  readonly To: readonly { readonly Address: string }[];
}

/** The link in the newest email to `to` with this subject, from the local mailbox (Mailpit). */
async function emailLink(to: string, subject: string): Promise<URL> {
  let seen: string[] = [];
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const list = (await (await fetch(`${MAILBOX}/api/v1/messages?limit=200`)).json()) as {
      messages: MailSummary[];
    };
    const found = list.messages.find(
      (message) =>
        message.Subject === subject && message.To.some((recipient) => recipient.Address.toLowerCase() === to),
    );
    if (found) {
      const message = (await (await fetch(`${MAILBOX}/api/v1/message/${found.ID}`)).json()) as {
        HTML: string;
      };
      const href = /href="([^"]+)"/.exec(message.HTML)?.[1];
      if (!href) throw new Error(`The email "${subject}" has no link`);
      return new URL(href.replaceAll('&amp;', '&'));
    }
    seen = list.messages.map(
      (message) => `${message.Subject} → ${message.To.map((r) => r.Address).join(', ')}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No email "${subject}" reached ${to}. The mailbox holds: ${seen.join('; ') || 'nothing'}`);
}

/** Opens an email link in a new browser and presses Continue on /auth/confirm. */
async function followLink(link: URL, supabase: AppSupabase = browser()) {
  expect(`${link.origin}${link.pathname}`).toBe(`${SITE}/auth/confirm`);
  const result = await verifyEmailLink(supabase, {
    tokenHash: link.searchParams.get('token_hash'),
    type: link.searchParams.get('type'),
  });
  return { result, supabase };
}

async function signedInEmail(supabase: AppSupabase): Promise<string | undefined> {
  const { data } = await supabase.auth.getClaims();
  return data?.claims.email;
}

/** A confirmed password account, made through the sign-up form and its confirmation email. */
async function confirmedAccount(label: string): Promise<string> {
  const email = newAddress(label);
  await expect(
    signUp(visit(), { name: 'Asha Rao', email, password: PASSWORD, consent: 'yes' }),
  ).resolves.toMatchObject({
    ok: true,
  });
  const { result } = await followLink(await emailLink(email, 'Confirm your email address'));
  expect(result).toEqual({ ok: true, recovery: false });
  return email;
}

describe('sign-in against the local Supabase (step 03 section 4.1)', () => {
  it('password sign-up: the email is confirmed first, consent is stored with versions (SP-02, SP-33)', async () => {
    const email = newAddress('password');
    const ctx = visit();
    await expect(
      signUp(ctx, { name: 'Asha Rao', email, password: PASSWORD, consent: 'yes' }),
    ).resolves.toEqual({
      ok: true,
      email,
      method: 'password',
    });

    // Not before the address is confirmed.
    await expect(passwordSignIn(visit(), { email, password: PASSWORD })).resolves.toEqual({
      ok: false,
      error: MESSAGES.unconfirmed,
      unconfirmed: true,
    });

    // The link works in another browser, and only once.
    const link = await emailLink(email, 'Confirm your email address');
    expect(link.searchParams.get('type')).toBe('email');
    const { result, supabase } = await followLink(link);
    expect(result).toEqual({ ok: true, recovery: false });
    await expect(signedInEmail(supabase)).resolves.toBe(email);
    expect((await followLink(link)).result).toEqual({ ok: false, error: MESSAGES.linkExpired });

    // The database stored the consent from the sign-up form as the account was created.
    const { data: consents, error } = await supabase.from('consents').select('document, version');
    expect(error).toBeNull();
    expect([...(consents ?? [])].sort((a, b) => a.document.localeCompare(b.document))).toEqual([
      { document: 'privacy', version: LEGAL_VERSIONS.privacy },
      { document: 'terms', version: LEGAL_VERSIONS.terms },
    ]);
    await expect(missingConsents(supabase)).resolves.toEqual([]);

    // Now the password works, and a wrong one gets the same answer as an unknown address.
    await expect(passwordSignIn(visit(), { email, password: PASSWORD })).resolves.toEqual({ ok: true });
    await expect(passwordSignIn(visit(), { email, password: 'wrong password' })).resolves.toEqual({
      ok: false,
      error: MESSAGES.wrongPassword,
    });
    await expect(
      passwordSignIn(visit(), { email: newAddress('nobody'), password: PASSWORD }),
    ).resolves.toEqual({
      ok: false,
      error: MESSAGES.wrongPassword,
    });
  });

  it('signing up again with a taken address looks the same as a new sign-up', async () => {
    const email = await confirmedAccount('taken');
    await expect(
      signUp(visit(), { name: 'Someone Else', email, password: 'another password', consent: 'yes' }),
    ).resolves.toEqual({ ok: true, email, method: 'password' });
  });

  it('magic link for a new address: signed in by the link, then asked for consent (SP-02, SP-33)', async () => {
    const email = newAddress('link');
    await expect(sendSignInLink(visit(), { email })).resolves.toEqual({ ok: true, email });

    // Auth sends a new address its confirmation email, which signs in as well.
    const { result, supabase } = await followLink(await emailLink(email, 'Confirm your email address'));
    expect(result).toEqual({ ok: true, recovery: false });
    await expect(signedInEmail(supabase)).resolves.toBe(email);

    // No consent came with this sign-up, so the consent page asks for it.
    await expect(missingConsents(supabase)).resolves.toEqual(['terms', 'privacy']);
    await expect(recordConsent(supabase, { agreed: 'yes' })).resolves.toEqual({ ok: true });
    await expect(missingConsents(supabase)).resolves.toEqual([]);
    await expect(recordConsent(supabase, { agreed: 'yes' })).resolves.toEqual({ ok: true });
  });

  it('magic link for an existing account signs it in', async () => {
    const email = await confirmedAccount('returning');
    await expect(sendSignInLink(visit(), { email })).resolves.toEqual({ ok: true, email });
    const link = await emailLink(email, 'Your sign-in link');
    expect(link.searchParams.get('type')).toBe('email');
    const { result, supabase } = await followLink(link);
    expect(result).toEqual({ ok: true, recovery: false });
    await expect(signedInEmail(supabase)).resolves.toBe(email);
  });

  it('password reset: the link signs in for /reset-password, and the new password replaces the old', async () => {
    const email = await confirmedAccount('reset');
    await expect(requestPasswordReset(visit(), { email })).resolves.toEqual({ ok: true, email });
    const link = await emailLink(email, 'Reset your password');
    expect(link.searchParams.get('type')).toBe('recovery');
    const { result, supabase } = await followLink(link);
    expect(result).toEqual({ ok: true, recovery: true });

    await expect(setNewPassword(supabase, { password: 'a brand new password' })).resolves.toEqual({
      ok: true,
    });
    await expect(passwordSignIn(visit(), { email, password: 'a brand new password' })).resolves.toEqual({
      ok: true,
    });
    await expect(passwordSignIn(visit(), { email, password: PASSWORD })).resolves.toMatchObject({
      ok: false,
    });
  });

  it('counts attempts in the database through the anon key and refuses past the limit (S03-14)', async () => {
    const supabase = browser();
    const visitor = { ip: '192.0.2.200', email: newAddress('limit') };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(checkAuthLimit(supabase, 'email-link', visitor)).resolves.toEqual({ ok: true });
    }
    const refused = await checkAuthLimit(supabase, 'email-link', visitor);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.retryAfterSeconds).toBeGreaterThan(3500);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(3601);
    }
  });

  it('hides Google until the project has a Google client (local Supabase has none)', async () => {
    await expect(googleSignInEnabled()).resolves.toBe(false);
  });
});
