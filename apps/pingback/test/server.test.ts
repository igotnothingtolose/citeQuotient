import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { DEFAULT_PORT, startServer, type RunningServer } from '../src/server';

describe('startServer', () => {
  let server: RunningServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('serves the app over HTTP on IPv4 and IPv6', async () => {
    const app = createApp({
      env: { APP_ENV: 'test' },
      sendTestError: () => Promise.resolve({ eventId: 'unused', delivered: true }),
      reportError: () => undefined,
    });
    server = await startServer(app, 0);
    for (const host of ['127.0.0.1', '[::1]']) {
      const response = await fetch(`http://${host}:${server.port}/health`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'ok', service: 'pingback' });
    }
  });

  it('defaults to port 8080 when Railway sets none', () => {
    expect(DEFAULT_PORT).toBe(8080);
  });
});
