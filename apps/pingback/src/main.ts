import { describeEnv, loadEnvOrExit, sendTestError, sentryOptions } from '@cq/config';
import * as Sentry from '@sentry/node';
import { createApp } from './app';
import { DEFAULT_PORT, startServer } from './server';

// Validate the environment first: a misconfigured service exits with status 1 (step 01 section 4.6).
const env = loadEnvOrExit('pingback');
Sentry.init(sentryOptions('pingback', env));
console.info(describeEnv('pingback', env));

const app = createApp({
  env,
  sendTestError: () => sendTestError(Sentry, 'pingback'),
  reportError: (error) => {
    console.error('pingback request failed:', error);
    Sentry.captureException(error);
  },
});

try {
  const server = await startServer(app, env.PORT === undefined ? DEFAULT_PORT : Number(env.PORT));
  console.info(`pingback listening on port ${server.port}`);

  let stopping = false;
  const stop = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.info(`pingback stopping (${signal})`);
    try {
      await server.close();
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
  await Sentry.close(2000);
  process.exit(1);
}
