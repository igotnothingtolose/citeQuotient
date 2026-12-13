import { describeEnv, loadEnvOrExit, sentryOptions } from '@cq/config';
import * as Sentry from '@sentry/node';
import { startWorker } from './worker';

// Validate the environment first: a misconfigured worker exits with status 1 (step 01 section 4.6).
const env = loadEnvOrExit('worker');
Sentry.init(sentryOptions('worker', env));
console.info(describeEnv('worker', env));

try {
  const worker = await startWorker({ redisUrl: env.REDIS_URL });

  let stopping = false;
  const stop = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.info(`worker stopping (${signal})`);
    try {
      await worker.stop();
    } finally {
      await Sentry.close(2000);
      process.exit(0);
    }
  };
  process.once('SIGTERM', (signal) => void stop(signal));
  process.once('SIGINT', (signal) => void stop(signal));
} catch (error) {
  Sentry.captureException(error);
  console.error(error instanceof Error ? error.message : 'worker failed to start');
  await Sentry.close(2000);
  process.exit(1);
}
