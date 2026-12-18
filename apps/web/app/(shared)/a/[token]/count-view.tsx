'use client';

import { useEffect } from 'react';
import { countWhenSeen } from '../../../../lib/audits/shared';

/** Counts the opening (F1-13); it shows nothing, and the report reads the same without it. */
export function CountView({ path }: { path: string }) {
  useEffect(
    () =>
      countWhenSeen(path, {
        document,
        storage: () => window.sessionStorage,
        send: (url) => navigator.sendBeacon(url),
      }),
    [path],
  );
  return null;
}
