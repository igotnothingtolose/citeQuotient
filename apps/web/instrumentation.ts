import * as Sentry from '@sentry/nextjs';

/**
 * Runs once when a server instance starts. It validates the web app's environment and refuses to
 * start when it is wrong (step 01 section 4.6), then starts Sentry with the web project's DSN.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const { describeEnv, loadEnv, sentryOptions } = await import('@cq/config');
  const env = loadEnv('web');
  console.info(describeEnv('web', env));

  Sentry.init(sentryOptions('web', env));
}

/** Reports errors from server components, route handlers and server actions. */
export const onRequestError = Sentry.captureRequestError;
