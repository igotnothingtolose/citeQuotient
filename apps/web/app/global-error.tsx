'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';

/** Last-resort error page for errors in the root layout; reports the error to Sentry. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body>
        <main style={{ maxWidth: 640, margin: '0 auto', padding: '72px 28px' }}>
          <h1>Something went wrong</h1>
          <p>The error has been reported. Please reload the page.</p>
        </main>
      </body>
    </html>
  );
}
