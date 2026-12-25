import { existsSync } from 'node:fs';
import path from 'node:path';
import { withSentryConfig } from '@sentry/nextjs/config';
import type { NextConfig } from 'next';

/**
 * The monorepo root. Locally every service reads the one .env.local there; a variable already set
 * in the real environment wins. (Next's own loader reads only apps/web and caches its first load.)
 */
const repoRoot = path.resolve(import.meta.dirname, '../..');
const localEnvFile = path.join(repoRoot, '.env.local');
if (existsSync(localEnvFile)) process.loadEnvFile(localEnvFile);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Internal packages ship TypeScript source; Next compiles them with the app.
  transpilePackages: [
    '@cq/adapters',
    '@cq/alerts',
    '@cq/audit',
    '@cq/billing',
    '@cq/config',
    '@cq/core',
    '@cq/emails',
    '@cq/evidence',
    '@cq/extraction',
    '@cq/onboarding',
    '@cq/reports',
    '@cq/slack',
    '@cq/source-gaps',
    '@cq/ui',
  ],
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  env: {
    // The browser SDK reads these at build time. A DSN is public by design; no secret goes here.
    NEXT_PUBLIC_SENTRY_DSN: process.env.SENTRY_DSN ?? '',
    NEXT_PUBLIC_APP_ENV: process.env.APP_ENV ?? 'development',
  },
};

export default withSentryConfig(nextConfig, {
  telemetry: false,
  silent: !process.env.CI,
  // Uploading source maps needs SENTRY_AUTH_TOKEN at build time; off until we decide to add it.
  sourcemaps: { disable: true },
});
