import { describeEnv, loadEnvOrExit, sendTestError, sentryOptions } from '@cq/config';
import * as Sentry from '@sentry/node';
import { createApp } from './app';
import { launchChromium } from './launch';
import { createPrinter } from './printer';
import { DEFAULT_PORT, startServer } from './server';

// Validate the environment first: a misconfigured service exits with status 1 (step 01 section 4.6).
const env = loadEnvOrExit('renderer');
Sentry.init(sentryOptions('renderer', env));
console.info(describeEnv('renderer', env));

const reportError = (error: unknown): void => {
  console.error('renderer:', error instanceof Error ? error.message : 'error');
  Sentry.captureException(error);
};

const printer = createPrinter({
  // The web app: APP_URL is set once deployed, and locally it is the local one.
  appUrl: env.APP_URL ?? 'http://localhost:3000',
  launch: () => launchChromium(env.APP_ENV),
  bypass: env.VERCEL_AUTOMATION_BYPASS_SECRET,
});

try {
  if (env.RENDERER_TOKEN === undefined)
    console.info('RENDERER_TOKEN is not set: every print is refused (fine for local development only)');
  try {
    console.info(`renderer: Chromium ${await printer.version()}`);
  } catch (error) {
    // Deployed, a service that cannot print must not replace one that can. On a developer's machine
    // without a browser the rest of `pnpm dev` goes on.
    if (env.APP_ENV === 'staging' || env.APP_ENV === 'production') throw error;
    console.info('renderer: no browser was found, so nothing can be printed');
  }

  const app = createApp({
    env,
    printer,
    sendTestError: () => sendTestError(Sentry, 'renderer'),
    reportError,
  });
  const server = await startServer(app, env.PORT === undefined ? DEFAULT_PORT : Number(env.PORT));
  console.info(`renderer listening on port ${server.port}`);

  let stopping = false;
  const stop = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.info(`renderer stopping (${signal})`);
    try {
      await server.close();
      await printer.close();
    } finally {
      await Sentry.close(2000);
      process.exit(0);
    }
  };
  process.once('SIGTERM', (signal) => void stop(signal));
  process.once('SIGINT', (signal) => void stop(signal));
} catch (error) {
  Sentry.captureException(error);
  console.error(error instanceof Error ? error.message : 'renderer failed to start');
  await printer.close();
  await Sentry.close(2000);
  process.exit(1);
}
