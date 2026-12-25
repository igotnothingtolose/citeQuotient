import { z } from 'zod';

/**
 * Environment variables for every service (step 01 section 4.6, SP-32).
 *
 * Each service validates its variables at start-up and refuses to boot when one it needs is
 * missing or malformed, or when a secret it must never hold is present. Error messages name
 * variables, never their values.
 *
 * Least privilege: `needs` lists only the services that read a variable today. A service gets a
 * secret in the step that starts using it (`plannedUse` says which), so no deployment holds keys
 * it does not use. `forbiddenIn` applies from day one in staging and production; locally all
 * services share one .env file, so there a forbidden variable is ignored rather than refused.
 */

export const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export const SERVICES = ['web', 'worker', 'pingback', 'renderer'] as const;
export type Service = (typeof SERVICES)[number];

/**
 * When a service needs a variable:
 * - `always`: in every environment, local development included;
 * - `deployed`: in staging and production; optional locally, where fixtures, the local
 *   filesystem or a no-op stand in for the outside service;
 * - `optional`: never required.
 */
export type Need = 'always' | 'deployed' | 'optional';

export interface VariableSpec {
  /** One line, used in error messages and kept in step with .env.example. */
  readonly description: string;
  /** The services that read this variable today, and when each one needs it. */
  readonly needs: Readonly<Partial<Record<Service, Need>>>;
  /** Who will read it once a later step builds that feature (documentation only). */
  readonly plannedUse?: string;
  /** Services that must never hold this variable, such as the web app and the service-role key. */
  readonly forbiddenIn?: readonly Service[];
  /** Secrets are never logged; only their names appear in messages. */
  readonly secret: boolean;
  readonly schema: z.ZodType<string>;
  /** What is wrong with a well-formed value in one environment, in words; null when nothing is. */
  readonly wrongIn?: (appEnv: AppEnv, value: string) => string | null;
}

function urlWithProtocol(protocols: readonly string[]): z.ZodType<string> {
  return z
    .string()
    .trim()
    .refine(
      (value) => {
        try {
          return protocols.includes(new URL(value).protocol);
        } catch {
          return false;
        }
      },
      `must be a URL starting with ${protocols.map((p) => `${p}//`).join(' or ')}`,
    );
}

const nonEmpty = z.string().trim().min(1, 'must not be empty');
const postgresUrl = urlWithProtocol(['postgres:', 'postgresql:']);
const httpUrl = urlWithProtocol(['http:', 'https:']);
const redisUrl = urlWithProtocol(['redis:', 'rediss:']);
/** Unguessable tokens: at least 32 characters, e.g. `openssl rand -hex 32` (128+ bits). */
const longToken = z.string().trim().min(32, 'must be at least 32 characters (try: openssl rand -hex 32)');
const base64Key32 = z
  .string()
  .trim()
  .refine(
    (value) => /^[A-Za-z0-9+/]+={0,2}$/.test(value) && Buffer.from(value, 'base64').length === 32,
    'must be 32 bytes encoded as base64 (try: openssl rand -base64 32)',
  );
const r2Bucket = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, 'must be a bucket name: lower-case letters, digits and dashes');
/** An email address, or "Name <address>" as email headers write it. */
const mailbox = z
  .string()
  .trim()
  .regex(
    /^(?:[^<>\p{Cc}]*<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/u,
    'must be an email address, or a name and an address: Name <name@example.com>',
  );
/** A webhook's signing secret, as Resend shows it: `whsec_` and base64. */
const webhookSecret = z
  .string()
  .trim()
  .refine(
    (value) =>
      /^whsec_[A-Za-z0-9+/]+={0,2}$/.test(value) &&
      Buffer.from(value.slice('whsec_'.length), 'base64').length >= 16,
    "must be the webhook's signing secret from Resend: whsec_ and base64",
  );
/** The id Slack gives an app, as its Basic Information page shows it. */
const slackClientId = z
  .string()
  .trim()
  .regex(/^\d{5,20}\.\d{5,20}$/, "must be the Slack app's client ID: two numbers with a dot between them");
/** What Slack signs with, or knows an app by: 32 hexadecimal characters. */
const slackSecret = z
  .string()
  .trim()
  .regex(
    /^[0-9a-f]{32}$/,
    'must be the 32 characters that Slack shows on the Basic Information page of the app',
  );
/** A Razorpay key: its mode is part of the id, so a test key is never mistaken for a live one. */
const razorpayKeyId = z
  .string()
  .trim()
  .regex(
    /^rzp_(?:test|live)_[A-Za-z0-9]{10,30}$/,
    'must be the key id Razorpay shows: rzp_test_ or rzp_live_, then letters and digits',
  );
const razorpayKeySecret = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9]{16,64}$/, 'must be the key secret Razorpay shows once: letters and digits');
/** An amount in US dollars, such as 5 or 2.50. */
const dollars = z
  .string()
  .trim()
  .regex(/^\d{1,6}(?:\.\d{1,6})?$/, 'must be an amount in US dollars, such as 5 or 2.50');
const port = z
  .string()
  .trim()
  .regex(/^\d{1,5}$/, 'must be a port number')
  .refine((value) => Number(value) > 0 && Number(value) < 65536, 'must be between 1 and 65535');

export const VARIABLES = {
  DATABASE_URL: {
    description:
      'Postgres connection string for the Supabase database; it bypasses row-level security, so workers only',
    needs: { worker: 'always' },
    // The web app reaches the database only through the Data API, as the signed-in person (S03-01); the
    // PDF service, which runs a browser, holds no secret but its own token.
    forbiddenIn: ['web', 'renderer'],
    secret: true,
    schema: postgresUrl,
  },
  SUPABASE_URL: {
    description: 'Supabase project URL',
    needs: { web: 'deployed' },
    plannedUse: 'worker when a later step needs the Supabase API; step 04 uses DATABASE_URL',
    secret: false,
    schema: httpUrl,
  },
  SUPABASE_ANON_KEY: {
    description:
      "Supabase anon (publishable) key; the web server acts with the signed-in user's session and never sends it to the browser",
    needs: { web: 'deployed' },
    secret: false,
    schema: nonEmpty,
  },
  SUPABASE_SERVICE_ROLE_KEY: {
    description: 'Supabase service-role key; bypasses row-level security, so workers only (SP-05)',
    needs: {},
    plannedUse: 'worker when a later step needs the Supabase API; step 04 uses DATABASE_URL',
    forbiddenIn: ['web', 'renderer'],
    secret: true,
    schema: nonEmpty,
  },
  REDIS_URL: {
    description: 'Redis for the BullMQ queues',
    needs: { worker: 'always', pingback: 'deployed' },
    plannedUse: 'web once it enqueues jobs',
    secret: true,
    schema: redisUrl,
  },
  R2_ACCOUNT_ID: {
    description: 'Cloudflare account ID that owns the R2 bucket',
    // The web app reads screenshots (step 09) and the PDFs of audits and client reports (steps 10 and
    // 13), with a key that may only read.
    needs: { web: 'optional', worker: 'deployed' },
    secret: false,
    schema: nonEmpty,
  },
  R2_ACCESS_KEY_ID: {
    description: 'R2 access key ID',
    // The web app reads screenshots (step 09) and the PDFs of audits and client reports (steps 10 and
    // 13), with a key that may only read.
    needs: { web: 'optional', worker: 'deployed' },
    secret: true,
    schema: nonEmpty,
  },
  R2_SECRET_ACCESS_KEY: {
    description: 'R2 secret access key',
    // The web app reads screenshots (step 09) and the PDFs of audits and client reports (steps 10 and
    // 13), with a key that may only read.
    needs: { web: 'optional', worker: 'deployed' },
    secret: true,
    schema: nonEmpty,
  },
  R2_BUCKET: {
    description: 'R2 bucket for raw answers, screenshots and PDFs (<name>-staging or <name>-prod)',
    // The web app reads screenshots (step 09) and the PDFs of audits and client reports (steps 10 and
    // 13), with a key that may only read.
    needs: { web: 'optional', worker: 'deployed' },
    secret: false,
    schema: r2Bucket,
  },
  DATAFORSEO_LOGIN: {
    description: 'DataForSEO API login; workers only',
    needs: { worker: 'deployed' },
    forbiddenIn: ['web', 'pingback', 'renderer'],
    secret: true,
    schema: nonEmpty,
  },
  DATAFORSEO_PASSWORD: {
    description: 'DataForSEO API password, rotated before first use (brief B1); workers only',
    needs: { worker: 'deployed' },
    forbiddenIn: ['web', 'pingback', 'renderer'],
    secret: true,
    schema: nonEmpty,
  },
  PINGBACK_SECRET: {
    description: 'Token in the pingback URL that DataForSEO calls',
    needs: { worker: 'deployed', pingback: 'deployed' },
    forbiddenIn: ['web'],
    secret: true,
    schema: longToken,
  },
  PINGBACK_URL: {
    description:
      'Public address of the pingback service, such as https://pingback.example.com; each task asks DataForSEO to call <PINGBACK_URL>/dataforseo/pingback',
    needs: { worker: 'deployed' },
    secret: false,
    schema: httpUrl,
  },
  RENDERER_URL: {
    description:
      "Address of the PDF service on Railway's private network, such as http://renderer.railway.internal:8090; without it, audit reports are published and client reports sent without a PDF",
    needs: { worker: 'optional' },
    secret: false,
    schema: httpUrl,
  },
  RENDERER_TOKEN: {
    description: 'Token the worker sends to the PDF service; both hold the same value',
    needs: { worker: 'optional', renderer: 'deployed' },
    forbiddenIn: ['web', 'pingback'],
    secret: true,
    schema: longToken,
  },
  VERCEL_AUTOMATION_BYPASS_SECRET: {
    description:
      "Vercel's secret for Protection Bypass for Automation: the PDF service opens reports on staging with it, where Vercel protects preview deployments",
    needs: { renderer: 'optional' },
    // Vercel sets it on the web app's own deployments too, so it is not forbidden there.
    secret: true,
    schema: nonEmpty,
  },
  DAILY_SPEND_BUDGET_USD: {
    description:
      'Daily spend on DataForSEO, page fetching and the LLMs, in US dollars, at which the founders are alerted (default 5)',
    needs: { worker: 'optional' },
    secret: false,
    schema: dollars,
  },
  BALANCE_ALERT_USD: {
    description: 'DataForSEO balance, in US dollars, below which the founders are alerted (default 10)',
    needs: { worker: 'optional' },
    secret: false,
    schema: dollars,
  },
  EXTRACTION_MODEL: {
    description:
      'The model for the extraction LLM pass (decision D7): haiku-5.5 (Anthropic) or gemini-2.5-flash-lite (Google); default haiku-5.5',
    needs: { worker: 'optional' },
    secret: false,
    // The ids of EXTRACTION_MODELS in @cq/extraction; the worker's tests keep the two in step.
    schema: z.enum(['haiku-5.5', 'gemini-2.5-flash-lite']),
  },
  ANTHROPIC_API_KEY: {
    description:
      'Anthropic API key: the extraction model when EXTRACTION_MODEL is haiku-5.5, and the words of audits, briefs and client reports; workers only',
    needs: { worker: 'optional' },
    forbiddenIn: ['web', 'pingback', 'renderer'],
    secret: true,
    schema: nonEmpty,
  },
  GEMINI_API_KEY: {
    description:
      'Google Gemini API key: the extraction model when EXTRACTION_MODEL is gemini-2.5-flash-lite; workers only',
    needs: { worker: 'optional' },
    forbiddenIn: ['web', 'pingback', 'renderer'],
    secret: true,
    schema: nonEmpty,
  },
  RESEND_API_KEY: {
    description:
      'Resend API key for the emails the app sends itself (invites from web, client reports and alerts from the worker); without it and EMAIL_FROM, deployments send none',
    needs: { web: 'optional', worker: 'optional' },
    secret: true,
    schema: nonEmpty,
  },
  EMAIL_FROM: {
    description:
      'Sender of those emails, at the domain verified in Resend, e.g. "Name <invites@mail.example.com>"; client reports go out from reports@ at the same domain, under the agency\'s name, and alerts from alerts@',
    needs: { web: 'optional', worker: 'optional' },
    secret: false,
    schema: mailbox,
  },
  RESEND_WEBHOOK_SECRET: {
    description:
      'Signing secret of the Resend webhook that tells the pingback service what became of the report emails; without it that route answers 404',
    needs: { pingback: 'optional' },
    forbiddenIn: ['web', 'renderer'],
    secret: true,
    schema: webhookSecret,
  },
  APP_URL: {
    description:
      "The app's public address, such as https://app.example.com; links in the app's own emails point there, never at a request's Host header, the page fetcher's user agent names its /bot page, and the PDF service opens reports there and nowhere else",
    needs: { web: 'optional', worker: 'deployed', renderer: 'deployed' },
    secret: false,
    schema: httpUrl,
  },
  SENTRY_DSN: {
    description: "Sentry DSN of this service's own Sentry project",
    needs: { web: 'deployed', worker: 'deployed', pingback: 'deployed', renderer: 'deployed' },
    secret: false,
    schema: httpUrl,
  },
  SLACK_CLIENT_ID: {
    description:
      'Client ID of our Slack app, for agencies that connect their Slack; without it, its secret and TOKEN_ENCRYPTION_KEY, the Alerts page says that Slack is not set up',
    needs: { web: 'optional' },
    secret: false,
    schema: slackClientId,
  },
  SLACK_CLIENT_SECRET: {
    description: 'Client secret of our Slack app: the web app trades the code of an installation with it',
    needs: { web: 'optional' },
    forbiddenIn: ['worker', 'pingback', 'renderer'],
    secret: true,
    schema: slackSecret,
  },
  SLACK_SIGNING_SECRET: {
    description:
      'Signing secret of our Slack app: Slack signs what it tells the pingback service with it, such as that the app was removed; without it that route answers 404',
    needs: { pingback: 'optional' },
    forbiddenIn: ['web', 'worker', 'renderer'],
    secret: true,
    schema: slackSecret,
  },
  TOKEN_ENCRYPTION_KEY: {
    description:
      'Key that encrypts the Slack tokens of workspaces in the database; the web app and the worker hold the same value',
    needs: { web: 'optional', worker: 'optional' },
    forbiddenIn: ['pingback', 'renderer'],
    secret: true,
    schema: base64Key32,
  },
  RAZORPAY_KEY_ID: {
    description:
      'Key id of our Razorpay account: rzp_test_ everywhere but in production; without it and its secret nobody can pay, and the billing page says so',
    needs: { worker: 'optional' },
    forbiddenIn: ['web', 'pingback', 'renderer'],
    secret: false,
    schema: razorpayKeyId,
    // Real money moves in production alone, and nobody gets a plan there with a test card.
    wrongIn: (appEnv, value) => {
      const live = value.startsWith('rzp_live_');
      if (live === (appEnv === 'production')) return null;
      return live
        ? 'is a live key, which takes real payments: outside production use a test key, rzp_test_'
        : 'is a test key, which takes no payment: production needs the live one, rzp_live_';
    },
  },
  RAZORPAY_KEY_SECRET: {
    description:
      'Key secret of our Razorpay account: it can take and refund money, so the worker alone has it',
    needs: { worker: 'optional' },
    forbiddenIn: ['web', 'pingback', 'renderer'],
    secret: true,
    schema: razorpayKeySecret,
  },
  RAZORPAY_WEBHOOK_SECRET: {
    description:
      'Secret we give the Razorpay webhook: Razorpay signs what it tells the pingback service with it; without it that route answers 404',
    needs: { pingback: 'optional' },
    forbiddenIn: ['web', 'worker', 'renderer'],
    secret: true,
    schema: longToken,
  },
  TEST_ROUTES_TOKEN: {
    description:
      'Turns on the test routes (Sentry test errors; the pingback list for the step 02 timing test), which callers must send it to; unset = routes off',
    needs: { web: 'optional', pingback: 'optional', renderer: 'optional' },
    secret: true,
    schema: longToken,
  },
  PORT: {
    description:
      'Port the pingback service (default 8080) or the PDF service (default 8090) listens on; Railway sets it',
    needs: { pingback: 'optional', renderer: 'optional' },
    secret: false,
    schema: port,
  },
} as const satisfies Record<string, VariableSpec>;

export type VariableName = keyof typeof VARIABLES;

type NeedOf<N extends VariableName, S extends Service> = S extends keyof (typeof VARIABLES)[N]['needs']
  ? (typeof VARIABLES)[N]['needs'][S]
  : 'none';

type NamesWithNeed<S extends Service, W extends Need> = {
  [N in VariableName]: NeedOf<N, S> extends W ? N : never;
}[VariableName];

/** The validated environment of one service: `always` variables are strings, the rest may be absent. */
export type EnvFor<S extends Service> = Readonly<
  { APP_ENV: AppEnv } & { [N in NamesWithNeed<S, 'always'>]: string } & {
    [N in NamesWithNeed<S, 'deployed' | 'optional'>]?: string;
  }
>;

export type EnvSource = Readonly<Record<string, string | undefined>>;

export class EnvValidationError extends Error {
  readonly service: Service;
  readonly problems: readonly string[];

  constructor(service: Service, appEnv: AppEnv, problems: readonly string[]) {
    super(
      [
        `${service} cannot start (APP_ENV=${appEnv}): ${problems.length} environment ${problems.length === 1 ? 'problem' : 'problems'}.`,
        ...problems.map((problem) => `  - ${problem}`),
        'See .env.example for every variable; secrets belong in Vercel, Railway or GitHub settings.',
      ].join('\n'),
    );
    this.name = 'EnvValidationError';
    this.service = service;
    this.problems = problems;
  }
}

export type VariableSpecs = Readonly<Record<string, VariableSpec>>;

function entries(variables: VariableSpecs): ReadonlyArray<[string, VariableSpec]> {
  return Object.entries(variables);
}

/** The variables a service reads, with when it needs each one. */
export function variablesFor(
  service: Service,
  variables: VariableSpecs = VARIABLES,
): ReadonlyArray<{ name: string; need: Need }> {
  return entries(variables).flatMap(([name, spec]) => {
    const need = spec.needs[service];
    return need ? [{ name, need }] : [];
  });
}

function isDeployed(appEnv: AppEnv): boolean {
  return appEnv === 'staging' || appEnv === 'production';
}

function isRequired(need: Need, appEnv: AppEnv): boolean {
  if (need === 'always') return true;
  if (need === 'deployed') return isDeployed(appEnv);
  return false;
}

function isAppEnv(value: string): value is AppEnv {
  return (APP_ENVS as readonly string[]).includes(value);
}

function resolveAppEnv(source: EnvSource, problems: string[]): AppEnv {
  const raw = source.APP_ENV?.trim();
  if (raw) {
    if (isAppEnv(raw)) return raw;
    problems.push(`APP_ENV must be one of ${APP_ENVS.join(', ')}`);
    return 'production';
  }
  if (source.NODE_ENV === 'production') {
    // A deployed build without APP_ENV must not fall back to development's leniency.
    problems.push('APP_ENV is missing; set it to staging or production when NODE_ENV=production');
    return 'production';
  }
  return source.NODE_ENV === 'test' ? 'test' : 'development';
}

function parseValue(
  spec: VariableSpec,
  value: string,
): { ok: true; value: string } | { ok: false; message: string } {
  const parsed = spec.schema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, message: parsed.error.issues[0]?.message ?? 'is not valid' };
}

/** Checks one value against its variable's format, e.g. before entering it in a platform's settings. */
export function checkVariable(
  name: VariableName,
  value: string,
): { ok: true; value: string } | { ok: false; message: string } {
  return parseValue(VARIABLES[name], value);
}

/**
 * Validates one service's environment against a variable spec and returns only the variables
 * that service reads, plus APP_ENV. Throws EnvValidationError listing every problem at once.
 */
export function validateEnv(
  variables: VariableSpecs,
  service: Service,
  source: EnvSource,
): Readonly<Record<string, string>> & { readonly APP_ENV: AppEnv } {
  const problems: string[] = [];
  const appEnv = resolveAppEnv(source, problems);
  const values: Record<string, string> = {};

  for (const [name, spec] of entries(variables)) {
    const raw = source[name];
    const present = raw !== undefined && raw.trim() !== '';

    if (spec.forbiddenIn?.includes(service)) {
      // Deployed services each have their own settings (Vercel, Railway), so a forbidden secret
      // there is a real leak. Locally every service shares one .env file; the value is ignored.
      if (present && isDeployed(appEnv)) {
        problems.push(`${name} must not be set for ${service}: ${spec.description}`);
      }
      continue;
    }

    const need = spec.needs[service];
    if (!need) continue;

    if (!present) {
      if (isRequired(need, appEnv)) problems.push(`${name} is missing: ${spec.description}`);
      continue;
    }

    const checked = parseValue(spec, raw);
    const wrong = checked.ok ? (spec.wrongIn?.(appEnv, checked.value) ?? null) : checked.message;
    if (checked.ok && wrong === null) values[name] = checked.value;
    else problems.push(`${name} ${wrong}`);
  }

  if (problems.length > 0) throw new EnvValidationError(service, appEnv, problems);
  return Object.freeze({ ...values, APP_ENV: appEnv });
}

/** Validates the environment of one service against the product's variable spec. */
export function loadEnv<S extends Service>(service: S, source: EnvSource = process.env): EnvFor<S> {
  return validateEnv(VARIABLES, service, source) as unknown as EnvFor<S>;
}

/**
 * Start-up helper for Node services: prints the problems and exits with status 1, so a
 * misconfigured worker or pingback service never starts half-working.
 */
export function loadEnvOrExit<S extends Service>(service: S, source: EnvSource = process.env): EnvFor<S> {
  try {
    return loadEnv(service, source);
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}

/** One log line naming which variables are set, for start-up logs. Never includes values. */
export function describeEnv(service: Service, env: Readonly<Record<string, unknown>>): string {
  const set: string[] = [];
  const unset: string[] = [];
  for (const { name } of variablesFor(service)) {
    (env[name] === undefined ? unset : set).push(name);
  }
  return `${service} APP_ENV=${String(env.APP_ENV)}; set: ${set.join(', ') || 'none'}; not set: ${unset.join(', ') || 'none'}`;
}
