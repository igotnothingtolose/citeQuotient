import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureRequestError: vi.fn() }));
vi.mock('@sentry/nextjs', () => sentry);

const { onRequestError, register } = await import('../instrumentation');

const DSN = 'https://public@o0.ingest.sentry.io/1';

describe('instrumentation register()', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('refuses to start a deployed web app without its Sentry DSN', async () => {
    vi.stubEnv('APP_ENV', 'staging');
    vi.stubEnv('SENTRY_DSN', '');
    await expect(register()).rejects.toThrow(/SENTRY_DSN is missing/);
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it('refuses to start a deployed web app that holds the service-role key (SP-05)', async () => {
    vi.stubEnv('APP_ENV', 'production');
    vi.stubEnv('SENTRY_DSN', DSN);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'x');
    await expect(register()).rejects.toThrow(/SUPABASE_SERVICE_ROLE_KEY must not be set for web/);
  });

  it('refuses to start a deployed web app without its Supabase project (step 03)', async () => {
    vi.stubEnv('APP_ENV', 'staging');
    vi.stubEnv('SENTRY_DSN', DSN);
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_ANON_KEY', '');
    await expect(register()).rejects.toThrow(/SUPABASE_URL is missing[\s\S]*SUPABASE_ANON_KEY is missing/);
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it('starts Sentry for its environment once the configuration is valid', async () => {
    vi.stubEnv('APP_ENV', 'staging');
    vi.stubEnv('SENTRY_DSN', DSN);
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
    await register();
    expect(sentry.init).toHaveBeenCalledTimes(1);
    expect(sentry.init.mock.calls[0]?.[0]).toMatchObject({
      dsn: DSN,
      enabled: true,
      environment: 'staging',
      initialScope: { tags: { service: 'web' } },
      dataCollection: { httpBodies: [], userInfo: false, cookies: false },
    });
  });

  it('starts locally without a DSN, with Sentry off', async () => {
    vi.stubEnv('APP_ENV', 'development');
    vi.stubEnv('SENTRY_DSN', '');
    await register();
    expect(sentry.init).toHaveBeenCalledWith(expect.objectContaining({ dsn: undefined, enabled: false }));
  });

  it('leaves the edge runtime alone', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    await register();
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it('reports request errors through Sentry', () => {
    expect(onRequestError).toBe(sentry.captureRequestError);
  });
});
