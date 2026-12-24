import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

/*
 * The built web app, started as it runs in production, against a stand-in for Supabase that knows
 * some report links: what the PDF service opens, without a database.
 */

const WEB = fileURLToPath(new URL('../../web', import.meta.url));

export interface WebApp {
  readonly url: string;
  /** The database functions the app called, in order. */
  readonly called: readonly string[];
  close(): Promise<void>;
}

const listen = (server: Server): Promise<number> =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** What each database function answers for each token; any other token is unknown. */
export type SharedLinks = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** Starts it with these links behind it. */
export async function startWebApp(shared: SharedLinks): Promise<WebApp> {
  const called: string[] = [];
  const supabase = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => void chunks.push(chunk));
    request.on('end', () => {
      const name = /\/rpc\/([a-z_]+)/.exec(request.url ?? '')?.[1] ?? request.url ?? '';
      called.push(name);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { p_token?: string };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(shared[name]?.[body.p_token ?? ''] ?? null));
    });
  });
  const database = await listen(supabase);
  const port = await freePort();
  const app = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '--port', String(port), '--hostname', '127.0.0.1'],
    {
      cwd: WEB,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        APP_ENV: 'test',
        NEXT_TELEMETRY_DISABLED: '1',
        SUPABASE_URL: `http://127.0.0.1:${database}`,
        SUPABASE_ANON_KEY: 'stand-in',
      },
    },
  );
  let log = '';
  for (const stream of [app.stdout, app.stderr])
    stream.on('data', (chunk: Buffer) => (log += chunk.toString()));
  const close = async () => {
    const ended = new Promise((resolve) => app.once('exit', resolve));
    if (app.exitCode === null && app.kill()) await ended;
    supabase.closeAllConnections();
    await new Promise((resolve) => supabase.close(resolve));
  };
  const url = `http://127.0.0.1:${port}`;
  const until = Date.now() + 30_000;
  while (!(await fetch(`${url}/api/health`).then(Boolean, () => false))) {
    if (app.exitCode !== null || Date.now() > until) {
      await close();
      throw new Error(`the web app did not start (has it been built?): ${log}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { url, called, close };
}
