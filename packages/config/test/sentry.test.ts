import { describe, expect, it, vi } from 'vitest';
import { SENTRY_DATA_COLLECTION, sendTestError, sentryOptions } from '../src';

describe('SENTRY_DATA_COLLECTION (SP-33)', () => {
  it('attaches nothing from requests, users, queues or databases', () => {
    expect(SENTRY_DATA_COLLECTION).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 5,
    });
  });
});

describe('sentryOptions', () => {
  const DSN = 'https://public@o0.ingest.sentry.io/1';

  it('reports to the service project, tagged with service and environment', () => {
    expect(sentryOptions('worker', { APP_ENV: 'staging', SENTRY_DSN: DSN })).toEqual({
      dsn: DSN,
      enabled: true,
      environment: 'staging',
      initialScope: { tags: { service: 'worker' } },
      dataCollection: SENTRY_DATA_COLLECTION,
    });
  });

  it('stays off without a DSN, as in local development', () => {
    const options = sentryOptions('pingback', { APP_ENV: 'development' });
    expect(options.enabled).toBe(false);
    expect(options.dsn).toBeUndefined();
  });
});

describe('sendTestError', () => {
  const fakeSentry = (enabled: boolean) => ({
    isEnabled: () => enabled,
    captureException: vi.fn(() => 'event-1'),
    flush: vi.fn(() => Promise.resolve(true)),
  });

  it('captures one error naming the service, then waits for delivery', async () => {
    const sentry = fakeSentry(true);
    await expect(sendTestError(sentry, 'pingback')).resolves.toEqual({ eventId: 'event-1', delivered: true });
    expect(sentry.captureException).toHaveBeenCalledWith(
      new Error('Sentry test error from pingback (step 01)'),
    );
    expect(sentry.flush).toHaveBeenCalledWith(5000);
  });

  it('reports nothing delivered when Sentry is off (no DSN)', async () => {
    const sentry = fakeSentry(false);
    await expect(sendTestError(sentry, 'worker')).resolves.toEqual({ eventId: null, delivered: false });
    expect(sentry.captureException).not.toHaveBeenCalled();
  });
});
