import { testRouteAllowed, type EnvFor, type TestErrorResult } from '@cq/config';
import { Hono } from 'hono';

export interface AppDeps {
  readonly env: EnvFor<'pingback'>;
  /** Sends one test error to Sentry. Injected, so tests need no Sentry. */
  readonly sendTestError: () => Promise<TestErrorResult>;
  /** Reports an unexpected error. */
  readonly reportError: (error: unknown) => void;
}

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * The pingback service's routes. Step 01 has the health check and the Sentry test route; step 02
 * adds the route DataForSEO calls when a task finishes.
 */
export function createApp({ env, sendTestError, reportError }: AppDeps): Hono {
  const app = new Hono();

  // Liveness for Railway's health check and the uptime monitor; reveals nothing about configuration.
  app.get('/health', (c) => c.json({ status: 'ok', service: 'pingback' }, 200, NO_STORE));

  // Answers 404, as if it did not exist, unless TEST_ROUTES_TOKEN is set and sent in x-test-token.
  app.post('/debug/sentry-test', async (c) => {
    if (!testRouteAllowed(env, c.req.header('x-test-token'))) return c.text('Not Found', 404);
    return c.json(await sendTestError(), 200, NO_STORE);
  });

  app.notFound((c) => c.text('Not Found', 404));
  app.onError((error, c) => {
    reportError(error);
    return c.text('Internal Server Error', 500);
  });

  return app;
}
