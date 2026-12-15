import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach } from 'vitest';

/** Local web sites for the page fetcher's tests; each is closed after its test. */

export type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export interface TestSite {
  readonly origin: string;
  readonly hits: string[];
  readonly agents: (string | undefined)[];
  close(): Promise<void>;
}

const sites: TestSite[] = [];
afterEach(async () => {
  await Promise.all(sites.splice(0).map((site) => site.close()));
});

/** A local web site; robots.txt answers 404 (no file: everything allowed) unless a route says otherwise. */
export async function site(routes: Record<string, Handler>): Promise<TestSite> {
  const hits: string[] = [];
  const agents: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    response.on('error', () => undefined);
    hits.push(request.url ?? '');
    agents.push(request.headers['user-agent']);
    const handler = routes[new URL(request.url ?? '/', 'http://site.test').pathname];
    if (handler) {
      handler(request, response);
    } else {
      response.statusCode = 404;
      response.end('not here');
    }
  });
  server.on('clientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const created: TestSite = {
    origin: `http://127.0.0.1:${port}`,
    hits,
    agents,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  sites.push(created);
  return created;
}

export const html =
  (body: string, status = 200, headers: Record<string, string> = {}): Handler =>
  (_request, response) => {
    response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
    response.end(body);
  };

export const text =
  (body: string, status = 200): Handler =>
  (_request, response) => {
    response.writeHead(status, { 'content-type': 'text/plain' });
    response.end(body);
  };

export const redirect =
  (location: string): Handler =>
  (_request, response) => {
    response.writeHead(302, { location });
    response.end();
  };
