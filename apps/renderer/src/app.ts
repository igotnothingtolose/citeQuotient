import { testRouteAllowed, tokensMatch, type EnvFor, type TestErrorResult } from '@cq/config';
import { Hono } from 'hono';
import { PrintError, isPrintable, type PrintFailure, type Printer } from './printer';

export interface AppDeps {
  readonly env: Pick<EnvFor<'renderer'>, 'APP_ENV' | 'RENDERER_TOKEN' | 'TEST_ROUTES_TOKEN'>;
  readonly printer: Pick<Printer, 'print'>;
  /** Sends one test error to Sentry. Injected, so tests need no Sentry. */
  readonly sendTestError: () => Promise<TestErrorResult>;
  /** Reports an unexpected error. */
  readonly reportError: (error: unknown) => void;
  /** Writes one log line; defaults to console.info. */
  readonly log?: (line: string) => void;
}

const NO_STORE = { 'cache-control': 'no-store' };

const STATUS = { page: 502, late: 504, browser: 500 } as const satisfies Record<PrintFailure, number>;

/** The path asked for, when it is one this service prints. */
async function printablePath(body: Promise<unknown>): Promise<string | null> {
  const asked = await body.catch(() => null);
  if (typeof asked !== 'object' || asked === null || !('path' in asked)) return null;
  return typeof asked.path === 'string' && isPrintable(asked.path) ? asked.path : null;
}

/**
 * The PDF service's routes: the health check, the Sentry test route, and the one the worker calls
 * with a report's path to get its PDF (step 10 section 4.5). It is reachable on Railway's private
 * network only, and asks for RENDERER_TOKEN besides.
 */
export function createApp(deps: AppDeps): Hono {
  const { env, printer, sendTestError, reportError } = deps;
  const log = deps.log ?? ((line: string) => console.info(line));
  const app = new Hono();

  // Liveness for Railway's health check; reveals nothing about configuration.
  app.get('/health', (c) => c.json({ status: 'ok', service: 'renderer' }, 200, NO_STORE));

  // Answers 404, as if it did not exist, unless TEST_ROUTES_TOKEN is set and sent in x-test-token.
  app.post('/debug/sentry-test', async (c) => {
    if (!testRouteAllowed(env, c.req.header('x-test-token'))) return c.text('Not Found', 404);
    return c.json(await sendTestError(), 200, NO_STORE);
  });

  /** `{"path": "/a/<token>"}` in, the PDF out. The path is a secret, so no log line or answer repeats it. */
  app.post('/pdf', async (c) => {
    const [, token] = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '') ?? [];
    if (!tokensMatch(token, env.RENDERER_TOKEN)) return c.json({ error: 'token' }, 401, NO_STORE);
    const path = await printablePath(c.req.json());
    if (path === null) return c.json({ error: 'path' }, 400, NO_STORE);

    const started = performance.now();
    const took = () => Math.round(performance.now() - started);
    try {
      const pdf = await printer.print(path);
      log(JSON.stringify({ event: 'pdf_printed', ms: took(), bytes: pdf.byteLength }));
      return c.body(new Uint8Array(pdf), 200, { ...NO_STORE, 'content-type': 'application/pdf' });
    } catch (error) {
      if (!(error instanceof PrintError)) throw error;
      log(JSON.stringify({ event: 'pdf_failed', ms: took(), reason: error.message }));
      // The worker tells the founders of a print that failed; what broke the browser is only known here.
      if (error.failure === 'browser') reportError(error);
      return c.json({ error: error.failure, reason: error.message }, STATUS[error.failure], NO_STORE);
    }
  });

  app.notFound((c) => c.text('Not Found', 404));
  app.onError((error, c) => {
    reportError(error);
    return c.text('Internal Server Error', 500);
  });

  return app;
}
