'use client';

import { useState } from 'react';
import { Icon } from './icons';

/** The prototype's "Copy CSV" and "Copy link": puts text on the clipboard and says so. */
export function CopyButton({
  text,
  label,
  className = 'btn',
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      <button
        type="button"
        className={className}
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
