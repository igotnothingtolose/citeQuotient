import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { googleSignInEnabled } from '../../lib/auth/settings';

const fetchMock = vi.fn<(input: URL, init?: RequestInit) => Promise<Response>>();

describe('googleSignInEnabled', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54321');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fetchMock.mockReset();
  });

  it("reads Auth's public settings, so the Google button shows only where it works", async () => {
    fetchMock.mockResolvedValue(Response.json({ external: { google: true, email: true } }));
    await expect(googleSignInEnabled()).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('http://127.0.0.1:54321/auth/v1/settings');
    expect(init?.headers).toEqual({ apikey: 'anon-key' });
  });

  it('hides the button when Google is off, the settings cannot be read, or Supabase is not set up', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ external: { google: false } }));
    await expect(googleSignInEnabled()).resolves.toBe(false);
    fetchMock.mockResolvedValueOnce(new Response('busy', { status: 503 }));
    await expect(googleSignInEnabled()).resolves.toBe(false);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(googleSignInEnabled()).resolves.toBe(false);
    vi.stubEnv('SUPABASE_URL', '');
    await expect(googleSignInEnabled()).resolves.toBe(false);
  });
});
