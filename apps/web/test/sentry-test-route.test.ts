import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sentry = vi.hoisted(() => ({
  isEnabled: vi.fn(() => true),
  captureException: vi.fn(() => 'event-id-1'),
  flush: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@sentry/nextjs', () => sentry);

const { POST } = await import('../app/api/debug/sentry-test/route');

const TOKEN = 't'.repeat(40);

function call(token?: string): Promise<Response> {
  const headers: Record<string, string> = token === undefined ? {} : { 'x-test-token': token };
  return POST(new Request('http://localhost/api/debug/sentry-test', { method: 'POST', headers }));
}

describe('POST /api/debug/sentry-test', () => {
  beforeEach(() => {
    vi.stubEnv('APP_ENV', 'test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('does not exist while TEST_ROUTES_TOKEN is unset', async () => {
    vi.stubEnv('TEST_ROUTES_TOKEN', '');
    expect((await call(TOKEN)).status).toBe(404);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('does not exist for a caller without the right token', async () => {
    vi.stubEnv('TEST_ROUTES_TOKEN', TOKEN);
    expect((await call()).status).toBe(404);
    expect((await call('wrong-token')).status).toBe(404);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it('sends one test error and waits for its delivery for the right token', async () => {
    vi.stubEnv('TEST_ROUTES_TOKEN', TOKEN);
    const response = await call(TOKEN);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ eventId: 'event-id-1', delivered: true });
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(sentry.flush).toHaveBeenCalledTimes(1);
  });
});
