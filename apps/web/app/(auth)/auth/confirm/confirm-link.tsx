'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import type { LinkType } from '../../../../lib/auth/flows';
import { MESSAGES } from '../../../../lib/auth/messages';
import { confirmEmailLink } from '../../actions';
import type { ErrorState } from '../../states';
import { Banner } from '../../ui';

const NO_ERROR: ErrorState = {};

export function ConfirmLink({ tokenHash, type }: { tokenHash: string | null; type: LinkType | null }) {
  const [state, confirm, confirming] = useActionState(confirmEmailLink, NO_ERROR);
  const error = !tokenHash || !type ? MESSAGES.linkExpired : state.error;
  const recovery = type === 'recovery';

  return (
    <>
      <div>
        <h1 className="auth-title">{recovery ? 'Reset your password' : 'Continue to sign in'}</h1>
        <p className="muted mt8">
          {recovery
            ? 'Continue to choose a new password. The link works once.'
            : 'This link signs you in and confirms your email address. It works once.'}
        </p>
      </div>
      {error ? (
        <>
          <Banner tone="bad">{error}</Banner>
          <p className="small muted">
            <Link href={recovery ? '/forgot-password' : '/sign-in'} className="linkbtn">
              {recovery ? 'Ask for a new link' : 'Back to sign in'}
            </Link>
          </p>
        </>
      ) : (
        <form action={confirm}>
          <input type="hidden" name="token_hash" value={tokenHash ?? ''} />
          <input type="hidden" name="type" value={type ?? ''} />
          <button type="submit" className="btn pri" disabled={confirming}>
            Continue
          </button>
        </form>
      )}
    </>
  );
}
