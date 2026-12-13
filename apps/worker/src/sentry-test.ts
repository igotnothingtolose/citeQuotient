/**
 * Sends one test error to the worker's Sentry project and prints its event id (step 01 section 7).
 * Run it where the worker runs, with the worker's variables: `node dist/sentry-test.js`.
 */
import { loadEnvOrExit, sendTestError, sentryOptions } from '@cq/config';
import * as Sentry from '@sentry/node';

const env = loadEnvOrExit('worker');
if (env.SENTRY_DSN === undefined) {
  console.error('SENTRY_DSN is not set, so there is nowhere to send the test error.');
  process.exit(1);
}

Sentry.init(sentryOptions('worker', env));
const result = await sendTestError(Sentry, 'worker');
console.info(JSON.stringify(result));
process.exit(result.delivered ? 0 : 1);
