import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import type { Hono } from 'hono';

/** Railway's private network reaches the service on PORT; this is the port when it is not set. */
export const DEFAULT_PORT = 8090;

export interface RunningServer {
  readonly port: number;
  close(): Promise<void>;
}

/** Serves the app on IPv4 and IPv6, as Railway's private network needs. Port 0 picks a free port (tests). */
export function startServer(app: Hono, port: number): Promise<RunningServer> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port, hostname: '::' }, (info: AddressInfo) => {
      server.off('error', reject);
      resolve({
        port: info.port,
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
          }),
      });
    });
    server.once('error', reject);
  });
}
