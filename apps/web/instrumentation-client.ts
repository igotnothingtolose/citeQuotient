import { SENTRY_DATA_COLLECTION } from '@cq/config/sentry';
import * as Sentry from '@sentry/nextjs';

// Mapped from SENTRY_DSN and APP_ENV in next.config.ts at build time.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

Sentry.init({
  dsn: dsn || undefined,
  enabled: Boolean(dsn),
  environment: process.env.NEXT_PUBLIC_APP_ENV,
  initialScope: { tags: { service: 'web' } },
  dataCollection: SENTRY_DATA_COLLECTION,
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
