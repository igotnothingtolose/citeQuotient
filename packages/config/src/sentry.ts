import type { ErrorEvent, ExhaustiveDataCollection } from '@sentry/core';
import type { AppEnv, Service } from './env';

/**
 * What our services let Sentry collect. Sentry is a third party, so no answer text, page text or
 * customer data goes to it (SP-33): an error keeps its message, its stack trace and the source
 * lines around each frame, and nothing from requests, users, queues or databases is attached.
 *
 * Typed as ExhaustiveDataCollection, so a Sentry update that adds a new category fails the type
 * check until we decide on it. This module has no Node imports: the browser SDK uses it too.
 */
export const SENTRY_DATA_COLLECTION: ExhaustiveDataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
};

/**
 * The secret in a link that opens without signing in (an invite, a client's evidence, an audit
 * report): 32 random bytes in base64url, as one part of an address.
 */
const LINK_TOKEN = /(?<=\/)[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;

function withoutTokens<T>(value: T): T {
  if (typeof value === 'string') return value.replace(LINK_TOKEN, '[token]') as T;
  if (Array.isArray(value)) return value.map(withoutTokens) as T;
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutTokens(entry)])) as T;
  return value;
}

/**
 * Takes link tokens out of an error before it is sent: the SDKs drop an address's query string but
 * keep its path, so an error on such a page would hand Sentry a link that works.
 */
export function maskLinkTokens(event: ErrorEvent): ErrorEvent {
  const { exception, request, contexts, breadcrumbs, message, transaction, extra, tags } = event;
  return {
    ...event,
    ...withoutTokens({ exception, request, contexts, breadcrumbs, message, transaction, extra, tags }),
  };
}

export interface SentryOptions {
  dsn: string | undefined;
  enabled: boolean;
  environment: AppEnv;
  initialScope: { tags: { service: Service } };
  dataCollection: ExhaustiveDataCollection;
  beforeSend: (event: ErrorEvent) => ErrorEvent;
}

/**
 * Sentry.init options shared by web, worker and pingback: errors only (no tracing, no replays),
 * reported only when the service has a DSN, tagged with the service and the environment.
 */
export function sentryOptions(
  service: Service,
  env: { readonly APP_ENV: AppEnv; readonly SENTRY_DSN?: string | undefined },
): SentryOptions {
  return {
    dsn: env.SENTRY_DSN,
    enabled: env.SENTRY_DSN !== undefined,
    environment: env.APP_ENV,
    initialScope: { tags: { service } },
    dataCollection: SENTRY_DATA_COLLECTION,
    beforeSend: maskLinkTokens,
  };
}

/** The Sentry calls a test error needs; the SDKs of all three services provide them. */
export interface SentryClientLike {
  isEnabled(): boolean;
  captureException(error: unknown): string;
  flush(timeoutMs?: number): Promise<boolean>;
}

/** What a Sentry test reports: the event id, and whether it reached Sentry. */
export interface TestErrorResult {
  readonly eventId: string | null;
  readonly delivered: boolean;
}

/**
 * Sends one test error and waits for its delivery, to prove a service's error reporting works
 * (step 01 section 7: "Sentry receives a test error from web, worker and pingback"). Without a
 * DSN Sentry is off, and the result says nothing was delivered.
 */
export async function sendTestError(sentry: SentryClientLike, service: Service): Promise<TestErrorResult> {
  if (!sentry.isEnabled()) return { eventId: null, delivered: false };
  const eventId = sentry.captureException(new Error(`Sentry test error from ${service} (step 01)`));
  return { eventId, delivered: await sentry.flush(5000) };
}
