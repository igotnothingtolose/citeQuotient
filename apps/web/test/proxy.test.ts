import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface CookieMethods {
  getAll: () => { name: string; value: string }[];
  setAll: (
    toSet: { name: string; value: string; options: Record<string, unknown> }[],
    headers: Record<string, string>,
  ) => void;
}

const ssr = vi.hoisted(() => ({
  createServerClient: vi.fn<(url: string, key: string, options: { cookies: CookieMethods }) => unknown>(),
}));
vi.mock('@supabase/ssr', () => ssr);

const { updateSession } = await import('../lib/supabase/proxy');
const { config } = await import('../proxy');

const NO_STORE = 'private, no-cache, no-store, must-revalidate, max-age=0';

/** A Supabase client whose session check finds `signedIn`, refreshing the cookie when asked. */
function supabaseWith({ signedIn, refresh = false }: { signedIn: boolean; refresh?: boolean }) {
  ssr.createServerClient.mockImplementation((_url, _key, { cookies }) => ({
    auth: {
      getClaims: () => {
        if (refresh) {
          cookies.setAll([{ name: 'sb-test-auth-token', value: 'fresh', options: { path: '/' } }], {
            'Cache-Control': NO_STORE,
          });
        }
        return Promise.resolve(
          signedIn ? { data: { claims: { sub: 'user-1' } }, error: null } : { data: null, error: null },
        );
      },
    },
  }));
}

const request = (path: string) =>
  new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: 'sb-test-auth-token=stale' } });
const passesThrough = (response: Response) => response.headers.get('x-middleware-next') === '1';

describe('proxy (step 03 section 4.1)', () => {
  beforeEach(() => {
    vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:24321');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    ssr.createServerClient.mockReset();
  });

  it('sends signed-out visitors to sign-in, remembering where they were going', async () => {
    supabaseWith({ signedIn: false });
    const response = await updateSession(request('/projects/7?tab=prompts'));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'http://localhost:3000/sign-in?next=%2Fprojects%2F7%3Ftab%3Dprompts',
    );
    const home = await updateSession(request('/'));
    expect(home.headers.get('location')).toBe('http://localhost:3000/sign-in');
  });

  it('lets signed-out visitors open the sign-in, email-link and public pages', async () => {
    supabaseWith({ signedIn: false });
    for (const path of [
      '/sign-in',
      '/sign-up',
      '/auth/confirm?token_hash=x&type=email',
      '/terms',
      '/pricing',
      '/bot',
    ]) {
      expect(passesThrough(await updateSession(request(path))), path).toBe(true);
    }
  });

  it('sends signed-in people from the sign-in pages on into the app, and lets them through elsewhere', async () => {
    supabaseWith({ signedIn: true });
    const response = await updateSession(request('/sign-in?next=%2Fprojects%2F7%3Ftab%3Dprompts'));
    expect(response.headers.get('location')).toBe('http://localhost:3000/projects/7?tab=prompts');
    const away = await updateSession(request('/sign-up?next=https://evil.example'));
    expect(away.headers.get('location')).toBe('http://localhost:3000/');
    expect(passesThrough(await updateSession(request('/projects/7')))).toBe(true);
    expect(passesThrough(await updateSession(request('/terms')))).toBe(true);
  });

  it('keeps a refreshed session, uncached, on pass-through and on redirect', async () => {
    supabaseWith({ signedIn: true, refresh: true });
    const through = await updateSession(request('/projects/7'));
    expect(through.cookies.get('sb-test-auth-token')?.value).toBe('fresh');
    expect(through.headers.get('cache-control')).toBe(NO_STORE);

    const redirected = await updateSession(request('/sign-up'));
    expect(redirected.status).toBe(307);
    expect(redirected.cookies.get('sb-test-auth-token')?.value).toBe('fresh');
    expect(redirected.headers.get('cache-control')).toBe(NO_STORE);
  });

  it('treats everyone as signed out when Supabase is not configured (local only)', async () => {
    vi.stubEnv('SUPABASE_URL', '');
    const response = await updateSession(request('/projects'));
    expect(response.headers.get('location')).toBe('http://localhost:3000/sign-in?next=%2Fprojects');
    expect(ssr.createServerClient).not.toHaveBeenCalled();
  });

  it('runs on pages only: API routes and static files answer for themselves', () => {
    const [matcher] = config.matcher;
    expect(matcher).toContain('api/');
    expect(matcher).toContain('_next/static');
  });
});
