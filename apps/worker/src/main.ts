import { fileURLToPath } from 'node:url';
import {
  DataForSeoClient,
  FolderRawStore,
  R2RawStore,
  microsFromDollars,
  type FileStore,
  type RawStore,
} from '@cq/adapters';
import { describeEnv, loadEnvOrExit, sentryOptions, type EnvFor } from '@cq/config';
import { botUserAgent } from '@cq/core';
import { submissionsPaused } from '@cq/db/pipeline';
import { sendThrough, transportOf } from '@cq/emails/transport';
import { createExtractionModel } from '@cq/extraction';
import { razorpay } from '@cq/payments';
import { checkToken, openToken, postMessage, revokeToken } from '@cq/slack';
import { PRODUCT } from '@cq/ui/brand';
import * as Sentry from '@sentry/node';
import postgres from 'postgres';
import { alertsJob } from './alerts/alerts';
import type { AlertDeps } from './alerts/deps';
import { noteSlackLost } from './alerts/slack-lost';
import { auditsJob } from './audit/audit';
import { pdfService } from './audit/pdf';
import {
  billingBooksJob,
  billingClockJob,
  billingClosingJob,
  billingExportsJob,
  billingJob,
  billingNoticesJob,
  billingPapersJob,
} from './billing/billing';
import type { BillingDeps } from './billing/deps';
import { followPaymentEvent } from './billing/events';
import { noteNoticeEvent } from './billing/notices';
import { reconcileBilling } from './billing/reconcile';
import type { FetcherDeps } from './fetcher/fetcher';
import { extractionModels } from './extract/models';
import { fetchPageJob } from './fetcher/job';
import { databasePageStore } from './fetcher/store';
import { pingbackUrlFor, type PipelineContext } from './pipeline/context';
import type { ReportDeps } from './reports/deps';
import { mailer } from './reports/mailer';
import { noteEmailEvent } from './reports/pauses';
import { reportsJob } from './reports/reports';
import { screenshotsJob } from './screenshots/screenshots';
import { setupJob } from './setup/setup';
import {
  checkSite,
  dnsResolver,
  fetcherHomePage,
  fetcherPageReader,
  type SiteCheckDeps,
} from './setup/site-check';
import { checkNames, FACTS_PAGE_MAX_AGE_MS, suggestFacts, type SuggestDeps } from './setup/suggest';
import type { SourceDeps } from './sources/deps';
import { countSources, sourceWorkJob } from './sources/sources';
import { startWorker } from './worker';

// Validate the environment first: a misconfigured worker exits with status 1 (step 01 section 4.6).
const env = loadEnvOrExit('worker');
Sentry.init(sentryOptions('worker', env));
console.info(describeEnv('worker', env));

/**
 * Raw answers go to R2 once deployed; locally, without R2, to .data/ in the repository, laid out
 * as the bucket is: the keys already start with raw/, so files land in .data/raw/dataforseo/...
 * (`pnpm import:fixtures` writes there too).
 */
function rawStore(env: EnvFor<'worker'>): RawStore & FileStore {
  if (env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET) {
    return new R2RawStore({
      accountId: env.R2_ACCOUNT_ID,
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      bucket: env.R2_BUCKET,
      fetch,
    });
  }
  return new FolderRawStore(fileURLToPath(new URL('../../../.data', import.meta.url)));
}

// The service connection bypasses row-level security: workers only (SP-05). prepare: false keeps it
// working through Supabase's transaction pooler as well as its session pooler.
const db = postgres(env.DATABASE_URL, {
  max: 10,
  prepare: false,
  onnotice: () => undefined,
  connection: { application_name: 'cq-worker' },
});

const dataforseo =
  env.DATAFORSEO_LOGIN && env.DATAFORSEO_PASSWORD
    ? new DataForSeoClient({ login: env.DATAFORSEO_LOGIN, password: env.DATAFORSEO_PASSWORD, fetch })
    : null;
const pingbackUrl =
  env.PINGBACK_URL && env.PINGBACK_SECRET ? pingbackUrlFor(env.PINGBACK_URL, env.PINGBACK_SECRET) : null;

const raw = rawStore(env);

const context: Omit<PipelineContext, 'enqueue'> = {
  db,
  dataforseo,
  raw,
  pingbackUrl,
  secrets: env.PINGBACK_SECRET ? [env.PINGBACK_SECRET] : [],
  // Each alert reaches the founders once, as a new Sentry issue that Sentry emails them; never
  // customers (SP-31). The message holds figures only, never answer text (SP-33).
  notify: (alert) => {
    Sentry.captureMessage(`[${alert.kind}] ${alert.message}`, {
      level: 'warning',
      fingerprint: ['ops-alert', alert.kind, alert.subject, alert.id],
      tags: { ops_alert: alert.kind },
    });
  },
  settings: {
    dailyBudgetMicros: microsFromDollars(Number(env.DAILY_SPEND_BUDGET_USD ?? '5')),
    balanceAlertMicros: microsFromDollars(Number(env.BALANCE_ALERT_USD ?? '10')),
  },
  now: () => new Date(),
  log: console,
};
if (!dataforseo || !pingbackUrl) {
  console.info('worker: DataForSEO or PINGBACK_URL is not set, so tasks wait unposted (local development)');
}

// The web app: APP_URL is set once deployed, and locally it is the local one.
const appUrl = env.APP_URL ?? 'http://localhost:3000';

// The page fetcher names itself and its /bot page on the web app (SP-25).
const fetcher: FetcherDeps = {
  store: databasePageStore(db),
  userAgent: botUserAgent(appUrl),
  contentParsing: dataforseo ? (request) => dataforseo.contentParsing(request) : null,
  contentParsingPaused: () => submissionsPaused(db),
  now: () => new Date(),
  log: console,
};

// The extraction model (D7) and every provider with a key, so a batch sent before a model change is
// still read. Each client gets its key explicitly and never falls back to a sign-in on the machine.
const models = extractionModels(env, createExtractionModel);
if (!models.current) {
  console.info('worker: no key for the extraction model, so answers are extracted without the LLM pass');
}

// Guided setup's domain and rival checks (step 07): a DNS lookup, then the home page through the
// page fetcher, so the checks obey robots.txt and never reach a private network as every read does.
// Its alias and facts suggestions ask the extraction model, and read pages through the fetcher too.
const siteChecks: SiteCheckDeps = {
  resolve: dnsResolver(),
  readHomePage: fetcherHomePage(fetcher),
  now: () => new Date(),
};
const suggestions: SuggestDeps = {
  model: models.current,
  readPage: fetcherPageReader(fetcher, FACTS_PAGE_MAX_AGE_MS),
  resolve: siteChecks.resolve,
  now: () => new Date(),
  log: console,
};
// Screenshots members ask for on the evidence card (step 09): copied to the same bucket as raw
// answers, since DataForSEO's link to an image lasts a day.
const screenshotsDue = screenshotsJob({
  db,
  dataforseo,
  store: raw,
  fetch,
  paused: () => submissionsPaused(db),
  now: () => new Date(),
  log: console,
});

// Instant audits (step 10): every few seconds, whatever is due for each one that is running. A
// service of its own prints the reports (S01-18).
const print =
  env.RENDERER_URL && env.RENDERER_TOKEN
    ? pdfService({ url: env.RENDERER_URL, token: env.RENDERER_TOKEN, fetch })
    : null;
if (!print) {
  console.info(
    'worker: RENDERER_URL or RENDERER_TOKEN is not set, so audits, client reports and invoices have no PDF',
  );
}
const auditsDue = auditsJob({
  fetcher,
  readPage: suggestions.readPage,
  resolve: siteChecks.resolve,
  models,
  files: raw,
  print,
  product: { name: PRODUCT.name, url: new URL('/sign-up', appUrl).href },
});

// Source gaps and the fix list (step 12): the pages the answers cite and the client's own site through
// the page fetcher, doubtful passages and facts to the extraction model, briefs to Claude Sonnet.
const sources: SourceDeps = {
  db,
  fetcher,
  resolve: siteChecks.resolve,
  models,
  now: () => new Date(),
  log: console,
};

// Client reports (step 13): made from the stored numbers, summed up by Claude Sonnet, printed by the same
// service as audits, and emailed; locally the emails go to the Supabase stack's own mailbox.
const now = () => new Date();
const transport = transportOf(env, `${PRODUCT.name} <reports@localhost>`);
if (!transport) {
  console.info(
    'worker: RESEND_API_KEY or EMAIL_FROM is not set, so client reports, alerts and notices about plans are not emailed',
  );
}
// One mail service for all of them, so what it cannot take now is left alone by each.
const mail =
  transport && mailer((message, idempotencyKey) => sendThrough(transport, message, { idempotencyKey }), now);
const reports: ReportDeps = {
  db,
  models,
  files: raw,
  print,
  mail,
  appUrl,
  product: { name: PRODUCT.name },
  now,
  log: console,
};

// Alerts (step 14): the rules over every check that is whole, by email and through our Slack app. The
// tokens of the agencies' Slacks open with a key that only the web app and this worker have (SP-30).
const tokenKey = env.TOKEN_ENCRYPTION_KEY;
if (!tokenKey) {
  console.info('worker: TOKEN_ENCRYPTION_KEY is not set, so alerts for a Slack channel go by email');
}
const alerts: AlertDeps = {
  db,
  mail,
  slack: {
    post: (token, message) => postMessage(token, message),
    check: (token) => checkToken(token),
    open: tokenKey ? (tokenBox, workspaceId) => openToken(tokenBox, workspaceId, tokenKey) : null,
  },
  appUrl,
  product: { name: PRODUCT.name },
  notify: context.notify,
  now,
  log: console,
};

// Billing (step 15): Razorpay's page for what an Owner wants to pay for, what a payment does to a plan, its
// invoice, the emails about it, and the end of a workspace. Razorpay's keys can take and refund money, so
// this worker alone has them (SP-32).
const { RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: keySecret } = env;
if (!keyId || !keySecret) {
  console.info('worker: RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET is not set, so nobody can pay');
}
const billing: BillingDeps = {
  db,
  provider: keyId && keySecret ? razorpay({ keyId, keySecret }) : null,
  appUrl,
  files: raw,
  print,
  mail,
  giveUpSlack: tokenKey
    ? async (tokenBox, workspaceId) => {
        const token = openToken(tokenBox, workspaceId, tokenKey);
        return token !== null && (await revokeToken(token)).ok;
      }
    : null,
  product: { name: PRODUCT.name },
  notify: context.notify,
  now,
  log: console,
};

const setupDue = setupJob({
  db,
  checkSite: (request) => checkSite(siteChecks, request),
  checkNames: (request) => checkNames(suggestions, request),
  suggestFacts: (request) => suggestFacts(suggestions, request),
  now: () => new Date(),
  log: console,
});

try {
  const worker = await startWorker({
    redisUrl: env.REDIS_URL,
    pipeline: {
      context,
      fetchPage: (data) => fetchPageJob(fetcher, data),
      setupDue,
      screenshotsDue,
      sourcesDue: () => countSources(sources),
      sourceWorkDue: sourceWorkJob(sources),
      auditsDue,
      reportsDue: reportsJob(reports),
      emailEvent: async (event) => {
        const noted = await noteEmailEvent(reports, event);
        return noted.outcome === 'unknown' ? noteNoticeEvent(billing, event) : noted;
      },
      alertsDue: alertsJob(alerts),
      slackEvent: (event) => noteSlackLost(alerts, event),
      billingDue: billingJob(billing),
      billingClock: billingClockJob(billing),
      billingPapers: billingPapersJob(billing),
      billingNotices: billingNoticesJob(billing),
      billingClosing: billingClosingJob(billing),
      billingExports: billingExportsJob(billing),
      billingReconcile: () => reconcileBilling(billing),
      billingBooks: billingBooksJob(billing),
      paymentEvent: (event) => followPaymentEvent(billing, event),
      models,
      report: (error, where) => {
        Sentry.captureException(error, { tags: { queue: where.queue, job: where.job } });
      },
    },
  });

  let stopping = false;
  const stop = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.info(`worker stopping (${signal})`);
    try {
      await worker.stop();
      await db.end({ timeout: 5 });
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
  await db.end({ timeout: 1 });
  await Sentry.close(2000);
  process.exit(1);
}
