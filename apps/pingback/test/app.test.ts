import { describe, expect, it, vi } from 'vitest';
import { createApp, type AppDeps } from '../src/app';

const TOKEN = 't'.repeat(40);

function appWith(env: AppDeps['env'] = { APP_ENV: 'test' }) {
  const deps = {
    env,
    sendTestError: vi.fn(() => Promise.resolve({ eventId: 'event-1', delivered: true })),
    reportError: vi.fn(),
  };
  return { app: createApp(deps), deps };
}

const post = (token?: string): RequestInit => ({
  method: 'POST',
  headers: token === undefined ? {} : { 'x-test-token': token },
});

describe('GET /health', () => {
  it('answers ok, uncached, and says nothing about configuration', async () => {
    const response = await appWith().app.request('/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok', service: 'pingback' });
  });
});

describe('POST /debug/sentry-test', () => {
  it('does not exist while TEST_ROUTES_TOKEN is unset', async () => {
    const { app, deps } = appWith();
    expect((await app.request('/debug/sentry-test', post(TOKEN))).status).toBe(404);
    expect(deps.sendTestError).not.toHaveBeenCalled();
  });

  it('does not exist for a caller without the right token', async () => {
    const { app, deps } = appWith({ APP_ENV: 'test', TEST_ROUTES_TOKEN: TOKEN });
    expect((await app.request('/debug/sentry-test', post())).status).toBe(404);
    expect((await app.request('/debug/sentry-test', post('wrong-token'))).status).toBe(404);
    expect(deps.sendTestError).not.toHaveBeenCalled();
  });

  it('sends one test error for the right token', async () => {
    const { app, deps } = appWith({ APP_ENV: 'test', TEST_ROUTES_TOKEN: TOKEN });
    const response = await app.request('/debug/sentry-test', post(TOKEN));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ eventId: 'event-1', delivered: true });
    expect(deps.sendTestError).toHaveBeenCalledTimes(1);
  });
});

describe('everything else', () => {
  it('answers 404 to unknown paths and methods', async () => {
    const { app } = appWith();
    expect((await app.request('/')).status).toBe(404);
    expect((await app.request('/health', { method: 'POST' })).status).toBe(404);
  });

  it('reports unexpected errors and answers 500 without details', async () => {
    const { app, deps } = appWith({ APP_ENV: 'test', TEST_ROUTES_TOKEN: TOKEN });
    deps.sendTestError.mockRejectedValueOnce(new Error('boom: secret detail'));
    const response = await app.request('/debug/sentry-test', post(TOKEN));
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Internal Server Error');
    expect(deps.reportError).toHaveBeenCalledWith(new Error('boom: secret detail'));
  });
});
