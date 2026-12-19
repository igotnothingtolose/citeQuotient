'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Reads the page again every few seconds while it waits for the worker, such as for a PDF being
 * printed. It goes when the page has its answer, rests while nobody looks, and gives up after
 * `times` looks.
 */
export function RefreshEvery({ seconds, times = 60 }: { seconds: number; times?: number }) {
  const router = useRouter();
  useEffect(() => {
    let looks = 0;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      looks += 1;
      if (looks >= times) window.clearInterval(timer);
      router.refresh();
    }, seconds * 1_000);
    return () => window.clearInterval(timer);
  }, [router, seconds, times]);
  return null;
}
