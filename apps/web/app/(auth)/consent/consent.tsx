'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { agreeToTerms, signOut } from '../actions';
import type { ErrorState } from '../states';
import { Banner } from '../ui';

const NO_ERROR: ErrorState = {};

export function Consent({
  email,
  next,
  purpose,
}: {
  email: string;
  next: string;
  purpose: { title: string; text: string };
}) {
  const [state, agree, agreeing] = useActionState(agreeToTerms, NO_ERROR);
  return (
    <>
      <div>
        <h1 className="auth-title">Before you start</h1>
        <p className="muted mt8">
          Signed in as <b>{email}</b>
        </p>
      </div>
      <div className="callout small">
        <b>{purpose.title}</b>
        <p className="muted mt8">{purpose.text}</p>
      </div>
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}
      <form action={agree}>
        <input type="hidden" name="next" value={next} />
        <label className="check">
          <input type="checkbox" name="agree" value="yes" required />
          <span>
            I agree to the{' '}
            <Link href="/terms" target="_blank" rel="noopener">
              terms of service
            </Link>{' '}
            and the{' '}
            <Link href="/privacy" target="_blank" rel="noopener">
              privacy policy
            </Link>
            .
          </span>
        </label>
        <div className="row between mt12">
          <button type="submit" className="btn pri" disabled={agreeing}>
            Continue
          </button>
        </div>
      </form>
      <form action={signOut}>
        <button type="submit" className="linkbtn small">
          Sign out
        </button>
      </form>
    </>
  );
}
