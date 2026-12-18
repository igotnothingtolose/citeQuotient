import type { ErrorEvent } from '@sentry/core';
import { describe, expect, it, vi } from 'vitest';
import { SENTRY_DATA_COLLECTION, maskLinkTokens, sendTestError, sentryOptions } from '../src';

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
      beforeSend: maskLinkTokens,
    });
  });

  it('stays off without a DSN, as in local development', () => {
    const options = sentryOptions('pingback', { APP_ENV: 'development' });
    expect(options.enabled).toBe(false);
    expect(options.dsn).toBeUndefined();
  });
});

describe('maskLinkTokens (SP-32, F1-13)', () => {
  // As long as a real one, and plainly not one.
  const TOKEN = 'a-report-link-token'.padEnd(43, '0');
  const ID = '0b6f1c1e-5a56-4c0e-9d53-0f4f7c8f2a10';

  it('sends no link that works, wherever an SDK puts the address', () => {
    const event: ErrorEvent = {
      type: undefined,
      event_id: 'e1',
      message: `Failed to load /a/${TOKEN}/pdf`,
      transaction: `/a/${TOKEN}`,
      request: { url: `https://app.example.com/a/${TOKEN}` },
      contexts: { nextjs: { request_path: `/e/${TOKEN}/${ID}`, router_path: '/e/[token]/[linkId]' } },
      breadcrumbs: [{ category: 'navigation', data: { from: '/', to: `/invite/${TOKEN}` } }],
      exception: {
        values: [
          {
            type: 'Error',
            value: `no answer from https://app.example.com/a/${TOKEN}`,
            stacktrace: { frames: [{ filename: `https://app.example.com/a/${TOKEN}`, lineno: 1 }] },
          },
        ],
      },
    };
    const sent = maskLinkTokens(event);
    expect(JSON.stringify(sent)).not.toContain(TOKEN);
    expect(sent.request?.url).toBe('https://app.example.com/a/[token]');
    expect(sent.contexts?.nextjs).toEqual({
      request_path: `/e/[token]/${ID}`,
      router_path: '/e/[token]/[linkId]',
    });
    expect(sent.exception?.values?.[0]?.stacktrace?.frames?.[0]).toEqual({
      filename: 'https://app.example.com/a/[token]',
      lineno: 1,
    });
  });

  it('leaves the rest of an error as it was', () => {
    const event: ErrorEvent = {
      type: undefined,
      event_id: 'e2',
      timestamp: 1_797_000_000,
      level: 'error',
      request: { url: `https://app.example.com/w/${ID}/projects/${ID}` },
      exception: { values: [{ type: 'TypeError', value: 'x is not a function' }] },
      tags: { service: 'web' },
    };
    expect(maskLinkTokens(event)).toEqual(event);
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
