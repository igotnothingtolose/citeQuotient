'use client';

import { useState } from 'react';
import { Icon } from './icons';

/** The prototype's "Copy CSV": puts text on the clipboard and says so. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      <button
        type="button"
        className="btn"
        onClick={() => {
          navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        <Icon name="copy" size={16} />
        {copied ? 'Copied' : label}
      </button>
      <span className="sr" role="status">
        {copied === null ? '' : copied ? 'Copied to the clipboard.' : 'Your browser did not allow copying.'}
      </span>
    </>
  );
}
