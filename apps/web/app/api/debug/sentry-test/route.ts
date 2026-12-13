import { loadEnv, sendTestError, testRouteAllowed } from '@cq/config';
import * as Sentry from '@sentry/nextjs';

export const dynamic = 'force-dynamic';

/**
 * Sends one test error to the web app's Sentry project, to prove error reporting works (step 01
 * section 7). It answers 404, as if it did not exist, unless TEST_ROUTES_TOKEN is set and the caller
 * sends the same token in the x-test-token header.
 */
export async function POST(request: Request): Promise<Response> {
  const env = loadEnv('web');
  if (!testRouteAllowed(env, request.headers.get('x-test-token'))) {
    return new Response('Not Found', { status: 404 });
  }
  const result = await sendTestError(Sentry, 'web');
  return Response.json(result, { headers: { 'cache-control': 'no-store' } });
}
