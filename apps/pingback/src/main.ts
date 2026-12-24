import { describeEnv, loadEnvOrExit, sendTestError, sentryOptions } from '@cq/config';
import * as Sentry from '@sentry/node';
import { createApp } from './app';
import { openEmailEventStore, type EmailEventStore } from './email-events';
import { openPingbackStore, type PingbackStore } from './pingbacks';
import { DEFAULT_PORT, startServer } from './server';

// Validate the environment first: a misconfigured service exits with status 1 (step 01 section 4.6).
const env = loadEnvOrExit('pingback');
Sentry.init(sentryOptions('pingback', env));
console.info(describeEnv('pingback', env));

const reportError = (error: unknown): void => {
  console.error('pingback request failed:', error instanceof Error ? error.message : error);
  Sentry.captureException(error);
};

let pingbacks: PingbackStore | undefined;
let emailEvents: EmailEventStore | undefined;
try {
  // Config requires REDIS_URL in staging and production; locally the service also runs without it.
  if (env.REDIS_URL === undefined) {
    console.info('REDIS_URL is not set: pingbacks will be answered 503 (fine for local development only)');
  } else {
    pingbacks = await openPingbackStore({ redisUrl: env.REDIS_URL });
    // Only where Resend calls (step 13): without its secret the route does not exist.
    if (env.RESEND_WEBHOOK_SECRET) emailEvents = await openEmailEventStore({ redisUrl: env.REDIS_URL });
  }

  const app = createApp({
    env,
    sendTestError: () => sendTestError(Sentry, 'pingback'),
    reportError,
    pingbacks,
    emailEvents,
  });

  const server = await startServer(app, env.PORT === undefined ? DEFAULT_PORT : Number(env.PORT));
  console.info(`pingback listening on port ${server.port}`);

  let stopping = false;
  const stop = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.info(`pingback stopping (${signal})`);
    try {
      await server.close();
      await pingbacks?.close();
      await emailEvents?.close();
    } finally {
      await Sentry.close(2000);
      process.exit(0);
    }
  };
  process.once('SIGTERM', (signal) => void stop(signal));
  process.once('SIGINT', (signal) => void stop(signal));
} catch (error) {
  Sentry.captureException(error);
  console.error(error instanceof Error ? error.message : 'pingback failed to start');
  await pingbacks?.close().catch(() => undefined);
  await emailEvents?.close().catch(() => undefined);
  await Sentry.close(2000);
  process.exit(1);
}
