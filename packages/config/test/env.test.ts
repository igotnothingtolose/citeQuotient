import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import {
  APP_ENVS,
  EnvValidationError,
  SERVICES,
  VARIABLES,
  checkVariable,
  describeEnv,
  loadEnv,
  loadEnvOrExit,
  validateEnv,
  variablesFor,
  type AppEnv,
  type EnvFor,
  type VariableName,
  type VariableSpec,
} from '../src';

function problemsOf(fn: () => unknown): readonly string[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof EnvValidationError) return error.problems;
    throw error;
  }
  throw new Error('expected an EnvValidationError');
}

const namesIn = (problems: readonly string[]) => problems.map((problem) => problem.split(' ')[0]);

/** A small spec that exercises every rule, whatever today's step happens to use. */
const SPEC = {
  QUEUE_URL: {
    description: 'queue for the worker',
    needs: { worker: 'always' },
    secret: true,
    schema: z.string().trim().startsWith('redis://', 'must start with redis://'),
  },
  MONITOR_DSN: {
    description: 'error monitoring once deployed',
    needs: { web: 'deployed', worker: 'deployed' },
    secret: false,
    schema: z.string().trim().min(1, 'must not be empty'),
  },
  DEBUG_TOKEN: {
    description: 'optional debug token for web',
    needs: { web: 'optional' },
    secret: true,
    schema: z.string().trim().min(32, 'must be at least 32 characters'),
  },
  WORKER_SECRET: {
    description: 'workers only',
    needs: { worker: 'optional' },
    forbiddenIn: ['web', 'pingback'],
    secret: true,
    schema: z.string().trim().min(1, 'must not be empty'),
  },
} as const satisfies Record<string, VariableSpec>;

describe('validateEnv: the rules', () => {
  it.each(APP_ENVS)('requires an `always` variable in %s', (appEnv) => {
    const problems = problemsOf(() => validateEnv(SPEC, 'worker', { APP_ENV: appEnv }));
    expect(problems).toContain('QUEUE_URL is missing: queue for the worker');
  });

  it('requires a `deployed` variable only in staging and production', () => {
    expect(validateEnv(SPEC, 'web', { APP_ENV: 'development' })).toEqual({ APP_ENV: 'development' });
    expect(validateEnv(SPEC, 'web', { APP_ENV: 'test' })).toEqual({ APP_ENV: 'test' });
    for (const appEnv of ['staging', 'production']) {
      expect(problemsOf(() => validateEnv(SPEC, 'web', { APP_ENV: appEnv }))).toEqual([
        'MONITOR_DSN is missing: error monitoring once deployed',
      ]);
    }
  });

  it('never requires an `optional` variable, but checks its format when set', () => {
    expect(validateEnv(SPEC, 'web', {})).toEqual({ APP_ENV: 'development' });
    expect(problemsOf(() => validateEnv(SPEC, 'web', { DEBUG_TOKEN: 'short' }))).toEqual([
      'DEBUG_TOKEN must be at least 32 characters',
    ]);
    expect(validateEnv(SPEC, 'web', { DEBUG_TOKEN: 'd'.repeat(32) }).DEBUG_TOKEN).toBe('d'.repeat(32));
  });

  it('returns only what the service reads, trimmed, plus APP_ENV, and freezes it', () => {
    const env = validateEnv(SPEC, 'web', {
      APP_ENV: 'staging',
      MONITOR_DSN: '  dsn  ',
      QUEUE_URL: 'redis://127.0.0.1:6379',
      PATH: '/usr/bin',
    });
    expect(env).toEqual({ APP_ENV: 'staging', MONITOR_DSN: 'dsn' });
    expect(Object.isFrozen(env)).toBe(true);
  });

  it('treats an empty or blank value as unset', () => {
    expect(problemsOf(() => validateEnv(SPEC, 'worker', { QUEUE_URL: '   ' }))).toEqual([
      'QUEUE_URL is missing: queue for the worker',
    ]);
  });

  it('refuses a forbidden secret in staging and production', () => {
    for (const appEnv of ['staging', 'production']) {
      const source = { APP_ENV: appEnv, MONITOR_DSN: 'dsn', WORKER_SECRET: 'value' };
      expect(problemsOf(() => validateEnv(SPEC, 'web', source))).toEqual([
        'WORKER_SECRET must not be set for web: workers only',
      ]);
    }
    const worker = validateEnv(SPEC, 'worker', { QUEUE_URL: 'redis://q', WORKER_SECRET: 'value' });
    expect(worker.WORKER_SECRET).toBe('value');
  });

  it('ignores a forbidden secret locally, where every service shares one .env file', () => {
    for (const appEnv of ['development', 'test']) {
      expect(validateEnv(SPEC, 'web', { APP_ENV: appEnv, WORKER_SECRET: 'value' })).toEqual({
        APP_ENV: appEnv,
      });
    }
  });

  it('reports every problem at once, naming variables but never their values', () => {
    let error: unknown;
    try {
      validateEnv(SPEC, 'worker', { APP_ENV: 'staging', QUEUE_URL: 'http://private-host:6379' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(EnvValidationError);
    const { message, problems } = error as EnvValidationError;
    expect(problems).toEqual([
      'QUEUE_URL must start with redis://',
      'MONITOR_DSN is missing: error monitoring once deployed',
    ]);
    expect(message.split('\n')[0]).toBe('worker cannot start (APP_ENV=staging): 2 environment problems.');
    expect(message).not.toContain('private-host');

    const leaked = 'leaked-secret-value';
    const forbidden = problemsOf(() =>
      validateEnv(SPEC, 'pingback', { APP_ENV: 'production', WORKER_SECRET: leaked }),
    );
    expect(forbidden.join('\n')).not.toContain(leaked);
  });

  it('defaults APP_ENV to development, or to test under the test runner', () => {
    expect(validateEnv(SPEC, 'web', {}).APP_ENV).toBe('development');
    expect(validateEnv(SPEC, 'web', { NODE_ENV: 'test' }).APP_ENV).toBe('test');
  });

  it('will not fall back to development when NODE_ENV=production', () => {
    const problems = problemsOf(() =>
      validateEnv(SPEC, 'web', { NODE_ENV: 'production', MONITOR_DSN: 'dsn' }),
    );
    expect(problems).toEqual([
      'APP_ENV is missing; set it to staging or production when NODE_ENV=production',
    ]);
  });

  it('rejects an unknown APP_ENV and judges the rest as production', () => {
    const problems = problemsOf(() => validateEnv(SPEC, 'web', { APP_ENV: 'prod' }));
    expect(problems).toEqual([
      'APP_ENV must be one of development, test, staging, production',
      'MONITOR_DSN is missing: error monitoring once deployed',
    ]);
  });
});

describe('VARIABLES: what each service uses today (least privilege, SP-32)', () => {
  const DSN = 'https://public@o0.ingest.sentry.io/1';
  const SUPABASE = { SUPABASE_URL: 'https://abcd.supabase.co', SUPABASE_ANON_KEY: 'anon-key' };
  const REDIS = 'rediss://default:pw@redis.internal:6380';
  const PINGBACK_SECRET = 'p'.repeat(64);
  const RENDERER_TOKEN = 'r'.repeat(64);
  const LOCAL_DB = 'postgresql://postgres:postgres@127.0.0.1:24322/postgres';
  const WORKER_DEPLOYED = {
    R2_ACCOUNT_ID: 'a'.repeat(32),
    R2_ACCESS_KEY_ID: 'r2-access-key-id',
    R2_SECRET_ACCESS_KEY: 'r2-secret',
    R2_BUCKET: 'citequotient-staging',
    DATAFORSEO_LOGIN: 'login',
    DATAFORSEO_PASSWORD: 'password',
    PINGBACK_SECRET,
    PINGBACK_URL: 'https://pingback.example.com',
    APP_URL: 'https://app.example.com',
  };

  it('gives each service only the variables it reads today', () => {
    expect(variablesFor('web')).toEqual([
      { name: 'SUPABASE_URL', need: 'deployed' },
      { name: 'SUPABASE_ANON_KEY', need: 'deployed' },
      // Step 09: screenshots taken on request, read with a key that may only read.
      { name: 'R2_ACCOUNT_ID', need: 'optional' },
      { name: 'R2_ACCESS_KEY_ID', need: 'optional' },
      { name: 'R2_SECRET_ACCESS_KEY', need: 'optional' },
      { name: 'R2_BUCKET', need: 'optional' },
      { name: 'RESEND_API_KEY', need: 'optional' },
      { name: 'EMAIL_FROM', need: 'optional' },
      { name: 'APP_URL', need: 'optional' },
      { name: 'SENTRY_DSN', need: 'deployed' },
      // Step 14: agencies connect their Slack, and its token is encrypted.
      { name: 'SLACK_CLIENT_ID', need: 'optional' },
      { name: 'SLACK_CLIENT_SECRET', need: 'optional' },
      { name: 'TOKEN_ENCRYPTION_KEY', need: 'optional' },
      { name: 'TEST_ROUTES_TOKEN', need: 'optional' },
    ]);
    expect(variablesFor('worker')).toEqual([
      { name: 'DATABASE_URL', need: 'always' },
      { name: 'REDIS_URL', need: 'always' },
      { name: 'R2_ACCOUNT_ID', need: 'deployed' },
      { name: 'R2_ACCESS_KEY_ID', need: 'deployed' },
      { name: 'R2_SECRET_ACCESS_KEY', need: 'deployed' },
      { name: 'R2_BUCKET', need: 'deployed' },
      { name: 'DATAFORSEO_LOGIN', need: 'deployed' },
      { name: 'DATAFORSEO_PASSWORD', need: 'deployed' },
      { name: 'PINGBACK_SECRET', need: 'deployed' },
      { name: 'PINGBACK_URL', need: 'deployed' },
      { name: 'RENDERER_URL', need: 'optional' },
      { name: 'RENDERER_TOKEN', need: 'optional' },
      { name: 'DAILY_SPEND_BUDGET_USD', need: 'optional' },
      { name: 'BALANCE_ALERT_USD', need: 'optional' },
      { name: 'EXTRACTION_MODEL', need: 'optional' },
      { name: 'ANTHROPIC_API_KEY', need: 'optional' },
      { name: 'GEMINI_API_KEY', need: 'optional' },
      // Step 13: client reports are emailed.
      { name: 'RESEND_API_KEY', need: 'optional' },
      { name: 'EMAIL_FROM', need: 'optional' },
      { name: 'APP_URL', need: 'deployed' },
      { name: 'SENTRY_DSN', need: 'deployed' },
      // Step 14: alerts are posted in Slack.
      { name: 'TOKEN_ENCRYPTION_KEY', need: 'optional' },
      // Step 15: customers pay, and are refunded.
      { name: 'RAZORPAY_KEY_ID', need: 'optional' },
      { name: 'RAZORPAY_KEY_SECRET', need: 'optional' },
    ]);
    expect(variablesFor('pingback')).toEqual([
      { name: 'REDIS_URL', need: 'deployed' },
      { name: 'PINGBACK_SECRET', need: 'deployed' },
      { name: 'RESEND_WEBHOOK_SECRET', need: 'optional' },
      { name: 'SENTRY_DSN', need: 'deployed' },
      { name: 'SLACK_SIGNING_SECRET', need: 'optional' },
      { name: 'RAZORPAY_WEBHOOK_SECRET', need: 'optional' },
      { name: 'TEST_ROUTES_TOKEN', need: 'optional' },
      { name: 'PORT', need: 'optional' },
    ]);
    expect(variablesFor('renderer')).toEqual([
      { name: 'RENDERER_TOKEN', need: 'deployed' },
      { name: 'VERCEL_AUTOMATION_BYPASS_SECRET', need: 'optional' },
      { name: 'APP_URL', need: 'deployed' },
      { name: 'SENTRY_DSN', need: 'deployed' },
      { name: 'TEST_ROUTES_TOKEN', need: 'optional' },
      { name: 'PORT', need: 'optional' },
    ]);
  });

  it('records a description, and a planned use for every variable no service reads yet', () => {
    for (const spec of Object.values(VARIABLES) as VariableSpec[]) {
      expect(spec.description.trim()).not.toBe('');
      const used = Object.keys(spec.needs).length > 0;
      expect(used || (spec.plannedUse ?? '').trim() !== '').toBe(true);
    }
  });

  it('boots web, pingback and the PDF service locally with nothing set, and the worker with Redis and the database only', () => {
    expect(loadEnv('web', {})).toEqual({ APP_ENV: 'development' });
    expect(loadEnv('pingback', {})).toEqual({ APP_ENV: 'development' });
    expect(loadEnv('renderer', {})).toEqual({ APP_ENV: 'development' });
    expect(loadEnv('worker', { REDIS_URL: 'redis://127.0.0.1:6379', DATABASE_URL: LOCAL_DB })).toEqual({
      APP_ENV: 'development',
      REDIS_URL: 'redis://127.0.0.1:6379',
      DATABASE_URL: LOCAL_DB,
    });
    expect(namesIn(problemsOf(() => loadEnv('worker', {})))).toEqual(['DATABASE_URL', 'REDIS_URL']);
  });

  it('requires DataForSEO, R2, the pingback address and secret and the app URL for the worker once deployed (step 04)', () => {
    const local = { REDIS_URL: REDIS, DATABASE_URL: LOCAL_DB };
    expect(
      namesIn(problemsOf(() => loadEnv('worker', { APP_ENV: 'staging', SENTRY_DSN: DSN, ...local }))),
    ).toEqual([
      'R2_ACCOUNT_ID',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_BUCKET',
      'DATAFORSEO_LOGIN',
      'DATAFORSEO_PASSWORD',
      'PINGBACK_SECRET',
      'PINGBACK_URL',
      'APP_URL',
    ]);
    const env = loadEnv('worker', { APP_ENV: 'production', SENTRY_DSN: DSN, ...local, ...WORKER_DEPLOYED });
    expect(env.DATAFORSEO_LOGIN).toBe('login');
    expect(env.DAILY_SPEND_BUDGET_USD).toBeUndefined();
    expect(loadEnv('worker', { ...local, DAILY_SPEND_BUDGET_USD: '0.05' }).DAILY_SPEND_BUDGET_USD).toBe(
      '0.05',
    );
  });

  it('takes real payments in production alone, and none there with a test key (step 15)', () => {
    const worker = { SENTRY_DSN: DSN, REDIS_URL: REDIS, DATABASE_URL: LOCAL_DB, ...WORKER_DEPLOYED };
    const [test, live] = ['rzp_test_AAAAAAAAAAAAAA', 'rzp_live_AAAAAAAAAAAAAA'];
    const withKey = (APP_ENV: string, RAZORPAY_KEY_ID: string) => () =>
      loadEnv('worker', { ...worker, APP_ENV, RAZORPAY_KEY_ID });
    expect(withKey('production', live)().RAZORPAY_KEY_ID).toBe(live);
    expect(withKey('staging', test)().RAZORPAY_KEY_ID).toBe(test);
    expect(withKey('development', test)().RAZORPAY_KEY_ID).toBe(test);
    expect(problemsOf(withKey('production', test))).toEqual([
      'RAZORPAY_KEY_ID is a test key, which takes no payment: production needs the live one, rzp_live_',
    ]);
    for (const appEnv of ['staging', 'development', 'test'])
      expect(problemsOf(withKey(appEnv, live))[0]).toMatch(/^RAZORPAY_KEY_ID is a live key/);
  });

  it.each(SERVICES)('requires Sentry for %s once deployed', (service) => {
    // Each service's own variables: what another holds is refused (tested below).
    const own = {
      web: SUPABASE,
      worker: { DATABASE_URL: LOCAL_DB, ...WORKER_DEPLOYED },
      pingback: { PINGBACK_SECRET },
      renderer: { RENDERER_TOKEN, APP_URL: 'https://app.example.com' },
    }[service];
    const problems = problemsOf(() => loadEnv(service, { APP_ENV: 'staging', REDIS_URL: REDIS, ...own }));
    expect(namesIn(problems)).toEqual(['SENTRY_DSN']);
  });

  it('requires Redis and the pingback secret for pingback once deployed, not locally (step 02)', () => {
    expect(namesIn(problemsOf(() => loadEnv('pingback', { APP_ENV: 'staging', SENTRY_DSN: DSN })))).toEqual([
      'REDIS_URL',
      'PINGBACK_SECRET',
    ]);
    const env = loadEnv('pingback', {
      APP_ENV: 'staging',
      SENTRY_DSN: DSN,
      REDIS_URL: REDIS,
      PINGBACK_SECRET,
    });
    expect(env.REDIS_URL).toBe(REDIS);
    expect(env.PINGBACK_SECRET).toBe(PINGBACK_SECRET);
    expect(loadEnv('pingback', { APP_ENV: 'development' })).toEqual({ APP_ENV: 'development' });
  });

  it('requires the app’s address and its own token for the PDF service once deployed (step 10)', () => {
    const base = { APP_ENV: 'staging', SENTRY_DSN: DSN };
    expect(namesIn(problemsOf(() => loadEnv('renderer', base)))).toEqual(['RENDERER_TOKEN', 'APP_URL']);
    const own = { ...base, RENDERER_TOKEN, APP_URL: 'https://app.example.com' };
    expect(loadEnv('renderer', own)).toEqual(own);
    expect(
      namesIn(
        problemsOf(() =>
          loadEnv('renderer', {
            ...own,
            DATABASE_URL: LOCAL_DB,
            SUPABASE_SERVICE_ROLE_KEY: 'x',
            DATAFORSEO_LOGIN: 'x',
            DATAFORSEO_PASSWORD: 'x',
            ANTHROPIC_API_KEY: 'x',
            GEMINI_API_KEY: 'x',
          }),
        ),
      ),
      // It runs a browser, so it holds nothing worth stealing.
    ).toEqual([
      'DATABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'DATAFORSEO_LOGIN',
      'DATAFORSEO_PASSWORD',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
    ]);
  });

  it('lets web hold the bypass secret, which Vercel sets there itself', () => {
    const env = { APP_ENV: 'staging', SENTRY_DSN: DSN, ...SUPABASE };
    expect(loadEnv('web', { ...env, VERCEL_AUTOMATION_BYPASS_SECRET: 'x'.repeat(32) })).toEqual(env);
  });

  it('requires the Supabase URL and anon key for web once deployed, not locally (step 03)', () => {
    expect(namesIn(problemsOf(() => loadEnv('web', { APP_ENV: 'staging', SENTRY_DSN: DSN })))).toEqual([
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
    ]);
    expect(loadEnv('web', { APP_ENV: 'production', SENTRY_DSN: DSN, ...SUPABASE })).toEqual({
      APP_ENV: 'production',
      SENTRY_DSN: DSN,
      ...SUPABASE,
    });
    expect(loadEnv('web', { APP_ENV: 'development', ...SUPABASE })).toEqual({
      APP_ENV: 'development',
      ...SUPABASE,
    });
  });

  it('refuses a guessable pingback secret without echoing it', () => {
    const weak = 'weak-secret';
    const problems = problemsOf(() =>
      loadEnv('pingback', { APP_ENV: 'staging', SENTRY_DSN: DSN, REDIS_URL: REDIS, PINGBACK_SECRET: weak }),
    );
    expect(problems).toEqual(['PINGBACK_SECRET must be at least 32 characters (try: openssl rand -hex 32)']);
    expect(problems.join('\n')).not.toContain(weak);
  });

  it('does not hand a service the variables of later steps', () => {
    const env = loadEnv('web', {
      APP_ENV: 'development',
      DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:24322/postgres',
      REDIS_URL: 'redis://127.0.0.1:6379',
    });
    expect(env).toEqual({ APP_ENV: 'development' });
  });

  it('keeps worker secrets out of web and pingback once deployed (SP-05)', () => {
    const base = { APP_ENV: 'production', SENTRY_DSN: DSN };
    const web = problemsOf(() =>
      loadEnv('web', {
        ...base,
        ...SUPABASE,
        // The database URL bypasses row-level security; web uses the Data API only (S03-01).
        DATABASE_URL: 'postgresql://postgres:secret@db.abcd.supabase.co:5432/postgres',
        SUPABASE_SERVICE_ROLE_KEY: 'x',
        DATAFORSEO_LOGIN: 'x',
        DATAFORSEO_PASSWORD: 'x',
        PINGBACK_SECRET: 'x'.repeat(40),
        // The LLM keys spend money on every call: the worker's alone (step 05).
        ANTHROPIC_API_KEY: 'x',
        GEMINI_API_KEY: 'x',
        RESEND_WEBHOOK_SECRET: 'x',
        SLACK_SIGNING_SECRET: 'x',
        // Razorpay's keys take and refund money: the worker's alone (step 15).
        RAZORPAY_KEY_ID: 'x',
        RAZORPAY_KEY_SECRET: 'x',
        RAZORPAY_WEBHOOK_SECRET: 'x',
      }),
    );
    expect(namesIn(web)).toEqual([
      'DATABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'DATAFORSEO_LOGIN',
      'DATAFORSEO_PASSWORD',
      'PINGBACK_SECRET',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'RESEND_WEBHOOK_SECRET',
      'SLACK_SIGNING_SECRET',
      'RAZORPAY_KEY_ID',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
    ]);
    const pingback = problemsOf(() =>
      loadEnv('pingback', {
        ...base,
        REDIS_URL: REDIS,
        PINGBACK_SECRET,
        DATAFORSEO_LOGIN: 'x',
        DATAFORSEO_PASSWORD: 'x',
        ANTHROPIC_API_KEY: 'x',
        // Slack's tokens are the web app's and the worker's to open (step 14).
        SLACK_CLIENT_SECRET: 'x',
        TOKEN_ENCRYPTION_KEY: 'x',
        RAZORPAY_KEY_SECRET: 'x',
      }),
    );
    expect(namesIn(pingback)).toEqual([
      'DATAFORSEO_LOGIN',
      'DATAFORSEO_PASSWORD',
      'ANTHROPIC_API_KEY',
      'SLACK_CLIENT_SECRET',
      'TOKEN_ENCRYPTION_KEY',
      'RAZORPAY_KEY_SECRET',
    ]);
  });

  const formats: ReadonlyArray<{ name: VariableName; value: string; expected: true | RegExp }> = [
    {
      name: 'DATABASE_URL',
      value: 'postgresql://postgres:postgres@127.0.0.1:24322/postgres',
      expected: true,
    },
    { name: 'DATABASE_URL', value: 'mysql://localhost/db', expected: /postgres:\/\/ or postgresql:\/\// },
    { name: 'SUPABASE_URL', value: 'not a url', expected: /http:\/\/ or https:\/\// },
    { name: 'REDIS_URL', value: 'rediss://default:pw@redis.internal:6380', expected: true },
    { name: 'REDIS_URL', value: 'http://127.0.0.1:6379', expected: /redis:\/\/ or rediss:\/\// },
    { name: 'R2_BUCKET', value: 'citequotient-staging', expected: true },
    { name: 'R2_BUCKET', value: 'Bad_Bucket', expected: /bucket name/ },
    { name: 'PINGBACK_SECRET', value: 'short', expected: /at least 32 characters/ },
    { name: 'TOKEN_ENCRYPTION_KEY', value: Buffer.alloc(32, 7).toString('base64'), expected: true },
    { name: 'TOKEN_ENCRYPTION_KEY', value: Buffer.alloc(16, 1).toString('base64'), expected: /32 bytes/ },
    { name: 'SENTRY_DSN', value: DSN, expected: true },
    { name: 'SENTRY_DSN', value: 'sentry-dsn', expected: /must be a URL/ },
    { name: 'PINGBACK_URL', value: 'https://pingback.example.com', expected: true },
    { name: 'PINGBACK_URL', value: 'pingback.example.com', expected: /http:\/\/ or https:\/\// },
    { name: 'DAILY_SPEND_BUDGET_USD', value: '5', expected: true },
    { name: 'DAILY_SPEND_BUDGET_USD', value: '0.25', expected: true },
    { name: 'DAILY_SPEND_BUDGET_USD', value: '-1', expected: /amount in US dollars/ },
    { name: 'BALANCE_ALERT_USD', value: 'ten', expected: /amount in US dollars/ },
    { name: 'EXTRACTION_MODEL', value: 'haiku-5.5', expected: true },
    { name: 'EXTRACTION_MODEL', value: 'gemini-2.5-flash-lite', expected: true },
    { name: 'EXTRACTION_MODEL', value: 'gpt-4o', expected: /haiku-5\.5/ },
    { name: 'RESEND_WEBHOOK_SECRET', value: 'whsec_plJ3nmyCDGBKInavdOK15jsl', expected: true },
    { name: 'RESEND_WEBHOOK_SECRET', value: 'plJ3nmyCDGBKInavdOK15jsl', expected: /whsec_/ },
    { name: 'RESEND_WEBHOOK_SECRET', value: 'whsec_short', expected: /whsec_/ },
    { name: 'SLACK_CLIENT_ID', value: '2210535565.0000000000001', expected: true },
    { name: 'SLACK_CLIENT_ID', value: 'A0APP', expected: /client ID/ },
    { name: 'SLACK_SIGNING_SECRET', value: '0123456789abcdef'.repeat(2), expected: true },
    { name: 'SLACK_CLIENT_SECRET', value: 'xoxb-not-this-one', expected: /32 characters/ },
    { name: 'RAZORPAY_KEY_ID', value: 'rzp_test_AAAAAAAAAAAAAA', expected: true },
    { name: 'RAZORPAY_KEY_ID', value: 'AAAAAAAAAAAAAA', expected: /rzp_test_ or rzp_live_/ },
    { name: 'RAZORPAY_KEY_SECRET', value: 'x'.repeat(24), expected: true },
    { name: 'RAZORPAY_KEY_SECRET', value: 'two words', expected: /letters and digits/ },
    { name: 'RAZORPAY_WEBHOOK_SECRET', value: 'short', expected: /at least 32 characters/ },
    { name: 'PORT', value: '8080', expected: true },
    { name: 'PORT', value: '70000', expected: /between 1 and 65535/ },
    { name: 'PORT', value: 'eighty', expected: /port number/ },
  ];

  it.each(formats)('checks the format of $name ($value)', ({ name, value, expected }) => {
    const result = checkVariable(name, value);
    if (expected === true) {
      expect(result).toEqual({ ok: true, value });
    } else {
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.message).toMatch(expected);
    }
  });

  it('describes the environment by variable names only', () => {
    const token = 't'.repeat(40);
    const env = loadEnv('pingback', {
      APP_ENV: 'staging',
      SENTRY_DSN: DSN,
      REDIS_URL: REDIS,
      PINGBACK_SECRET,
      TEST_ROUTES_TOKEN: token,
    });
    const line = describeEnv('pingback', env);
    expect(line).toBe(
      'pingback APP_ENV=staging; set: REDIS_URL, PINGBACK_SECRET, SENTRY_DSN, TEST_ROUTES_TOKEN; not set: RESEND_WEBHOOK_SECRET, SLACK_SIGNING_SECRET, RAZORPAY_WEBHOOK_SECRET, PORT',
    );
    for (const secret of [token, PINGBACK_SECRET, 'pw@redis']) expect(line).not.toContain(secret);
  });
});

describe('loadEnvOrExit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints the problems and exits with status 1', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit');
    });
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => loadEnvOrExit('worker', { APP_ENV: 'development' })).toThrow('process.exit');
    expect(exit).toHaveBeenCalledWith(1);
    expect(String(printed.mock.calls[0]?.[0])).toContain('REDIS_URL is missing');
  });

  it('returns the environment when it is valid', () => {
    expect(loadEnvOrExit('pingback', { APP_ENV: 'test', PORT: '8080' })).toEqual({
      APP_ENV: 'test',
      PORT: '8080',
    });
  });
});

describe('EnvFor types (checked by tsc in `pnpm typecheck`)', () => {
  it('types each service with only the variables it reads', () => {
    expectTypeOf<EnvFor<'web'>['APP_ENV']>().toEqualTypeOf<AppEnv>();
    expectTypeOf<EnvFor<'web'>['SENTRY_DSN']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<EnvFor<'web'>>().not.toHaveProperty('DATABASE_URL');
    expectTypeOf<EnvFor<'web'>>().not.toHaveProperty('SUPABASE_SERVICE_ROLE_KEY');
    expectTypeOf<EnvFor<'web'>>().not.toHaveProperty('DATAFORSEO_PASSWORD');
    expectTypeOf<EnvFor<'worker'>['REDIS_URL']>().toEqualTypeOf<string>();
    expectTypeOf<EnvFor<'worker'>['DATABASE_URL']>().toEqualTypeOf<string>();
    expectTypeOf<EnvFor<'worker'>['DATAFORSEO_PASSWORD']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<EnvFor<'pingback'>['PORT']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<EnvFor<'pingback'>['REDIS_URL']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<EnvFor<'pingback'>['PINGBACK_SECRET']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<EnvFor<'pingback'>>().not.toHaveProperty('DATAFORSEO_PASSWORD');
    expectTypeOf<EnvFor<'worker'>['ANTHROPIC_API_KEY']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<EnvFor<'web'>>().not.toHaveProperty('ANTHROPIC_API_KEY');
    expectTypeOf<EnvFor<'web'>>().not.toHaveProperty('GEMINI_API_KEY');
  });
});

describe('.env.example', () => {
  const examplePath = fileURLToPath(new URL('../../../.env.example', import.meta.url));
  const lines = readFileSync(examplePath, 'utf8').split('\n');
  const listed = lines
    .map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);

  /** The comment lines directly above a variable, joined into one string. */
  function commentAbove(name: string): string {
    const index = lines.findIndex((line) => line.startsWith(`${name}=`));
    const comment: string[] = [];
    for (let i = index - 1; i >= 0 && lines[i]?.startsWith('#'); i -= 1) {
      comment.unshift((lines[i] ?? '').replace(/^#\s?/, ''));
    }
    return comment.join(' ');
  }

  function usedBy(spec: VariableSpec): string {
    const uses = SERVICES.flatMap((service) => {
      const need = spec.needs[service];
      return need ? [`${service} [${need}]`] : [];
    });
    return uses.length > 0 ? uses.join(', ') : 'none yet';
  }

  it('lists every variable exactly once, and nothing else', () => {
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(['APP_ENV', ...Object.keys(VARIABLES)].sort());
  });

  it('contains every variable named in step 01 section 4.6', () => {
    const fromStep01 = [
      'DATABASE_URL',
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'REDIS_URL',
      'R2_ACCOUNT_ID',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_BUCKET',
      'DATAFORSEO_LOGIN',
      'DATAFORSEO_PASSWORD',
      'PINGBACK_SECRET',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'RESEND_API_KEY',
      'SENTRY_DSN',
      'TOKEN_ENCRYPTION_KEY',
    ];
    expect(listed).toEqual(expect.arrayContaining(fromStep01));
  });

  it('comments every variable with who uses it and when, matching packages/config', () => {
    expect(commentAbove('APP_ENV')).not.toBe('');
    for (const [name, spec] of Object.entries(VARIABLES) as Array<[string, VariableSpec]>) {
      const comment = commentAbove(name);
      expect(comment, name).toContain(`Used by: ${usedBy(spec)}.`);
      if (spec.plannedUse) expect(comment, name).toContain(`Planned: ${spec.plannedUse}.`);
    }
  });

  it('is matched by the secrets runbook, which names every variable', () => {
    const runbook = readFileSync(
      fileURLToPath(new URL('../../../docs/runbooks/secrets.md', import.meta.url)),
      'utf8',
    );
    for (const name of Object.keys(VARIABLES)) expect(runbook, name).toContain(`\`${name}\``);
  });

  it('holds no secret values: secrets are blank or point at a local service', () => {
    for (const [name, spec] of Object.entries(VARIABLES) as Array<[string, VariableSpec]>) {
      if (!spec.secret) continue;
      const value = (lines.find((line) => line.startsWith(`${name}=`)) ?? '').slice(name.length + 1);
      if (value !== '') expect(new URL(value).hostname, name).toBe('127.0.0.1');
    }
  });
});
