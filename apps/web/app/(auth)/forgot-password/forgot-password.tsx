'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { emailPasswordReset } from '../actions';
import type { LinkFormState } from '../states';
import { Banner } from '../ui';

const NOTHING_SENT: LinkFormState = {};

/** "Forgot password?": emails a link that leads to /reset-password. */
export function ForgotPassword() {
  const [state, send, sending] = useActionState(emailPasswordReset, NOTHING_SENT);

  if (state.sentTo) {
    return (
      <>
        <div>
          <h1 className="auth-title">Check your inbox</h1>
          <p className="muted mt8">
            If there is an account for <b>{state.sentTo}</b>, we sent it a link to choose a new password. It
            works once and expires in 15 minutes.
          </p>
        </div>
        <p className="small muted">
          <Link href="/sign-in" className="linkbtn">
            Back to sign in
          </Link>
        </p>
      </>
    );
  }

  return (
    <>
      <div>
        <h1 className="auth-title">Reset your password</h1>
        <p className="muted mt8">We will email you a link to choose a new one.</p>
      </div>
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}
      <form action={send}>
        <div className="field">
          <label htmlFor="reset-email">Email</label>
          <input
            type="email"
            id="reset-email"
            name="email"
            autoComplete="email"
            required
            defaultValue={state.email}
          />
        </div>
        <div className="row between">
          <button type="submit" className="btn pri" disabled={sending}>
            Email me a link
          </button>
          <Link href="/sign-in" className="linkbtn small">
            Back to sign in
          </Link>
        </div>
      </form>
    </>
  );
}
