'use client';

import { captureTime } from '@cq/evidence/time';
import { useState, useSyncExternalStore } from 'react';
import { Icon } from './icons';

const never = () => () => undefined;

const viewerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * When the engine answered, in the viewer's own zone: "7 December 2026, 10:42 IST" (step 09
 * section 4.1). The server knows no zone, so the page first shows UTC, labelled, and the browser
 * swaps in the viewer's zone as it hydrates.
 */
export function CaptureTime({ iso }: { iso: string }) {
  const local = useSyncExternalStore(
    never,
    () => captureTime(iso, viewerZone()),
    () => null,
  );
  return <time dateTime={iso}>{local ?? captureTime(iso)}</time>;
}

/**
 * Copies the answer's permalink (F3-10): this site's address of the card, which reports and alerts
 * point to. Only members of the workspace can open it.
 */
export function PermalinkButton({ path }: { path: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      <button
        type="button"
        className="btn"
        onClick={() => {
          navigator.clipboard.writeText(new URL(path, window.location.origin).toString()).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        <Icon name="link" size={16} />
        {copied ? 'Copied' : 'Copy permalink'}
      </button>
      <span className="sr" role="status">
        {copied === null
          ? ''
          : copied
            ? 'Permalink copied to the clipboard.'
            : 'Your browser did not allow copying.'}
      </span>
    </>
  );
}
