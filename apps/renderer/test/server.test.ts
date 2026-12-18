import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { DEFAULT_PORT, startServer, type RunningServer } from '../src/server';

describe('startServer', () => {
  let server: RunningServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('serves the app over HTTP on IPv4 and on IPv6, which Railway’s private network may use', async () => {
    const app = createApp({
      env: { APP_ENV: 'test' },
      printer: { print: () => Promise.reject(new Error('unused')) },
      sendTestError: () => Promise.resolve({ eventId: 'unused', delivered: true }),
      reportError: () => undefined,
    });
    server = await startServer(app, 0);
    for (const host of ['127.0.0.1', '[::1]']) {
      const response = await fetch(`http://${host}:${server.port}/health`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'ok', service: 'renderer' });
    }
  });

  it('defaults to the port the worker’s RENDERER_URL names', () => {
    expect(DEFAULT_PORT).toBe(8090);
  });
});
