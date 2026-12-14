'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { emailSignInLink, signInWithPassword } from '../actions';
import type { LinkFormState, PasswordFormState } from '../states';
import { Banner, GoogleButton, ResendConfirmation } from '../ui';

export interface Notice {
  readonly tone: 'bad' | 'info';
  readonly text: string;
}

const NO_LINK: LinkFormState = {};
const NO_PASSWORD: PasswordFormState = {};

/** The prototype's sign-in screen, with its "Check your inbox" state for magic links. */
export function SignIn({ next, google, notice }: { next: string; google: boolean; notice: Notice | null }) {
  const [link, sendLink, sendingLink] = useActionState(emailSignInLink, NO_LINK);
  const [password, signIn, signingIn] = useActionState(signInWithPassword, NO_PASSWORD);
  const [dismissed, setDismissed] = useState<LinkFormState | null>(null);
  const signUpHref = next === '/' ? '/sign-up' : `/sign-up?next=${encodeURIComponent(next)}`;

  if (link.sentTo && link !== dismissed) {
    return (
      <>
        <div>
          <h1 className="auth-title">Check your inbox</h1>
          <p className="muted mt8">
            We sent a sign-in link to <b>{link.sentTo}</b>. It works once and expires in 15 minutes.
          </p>
        </div>
        <div className="row mt24">
          <button type="button" className="btn ghost" onClick={() => setDismissed(link)}>
            Use another way
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div>
        <h1 className="auth-title">Sign in</h1>
        <p className="muted mt8">to your workspace</p>
      </div>
      {notice ? <Banner tone={notice.tone}>{notice.text}</Banner> : null}
      {google ? <GoogleButton label="Continue with Google" next={next} /> : null}

      <form action={sendLink} className="row nowrap">
        <input type="hidden" name="next" value={next} />
        <input
          type="email"
          name="email"
          placeholder="you@company.com"
          aria-label="Email"
          autoComplete="email"
          required
          defaultValue={link.email}
          aria-invalid={link.error ? true : undefined}
        />
        <button type="submit" className="btn" disabled={sendingLink}>
          Email me a link
        </button>
      </form>
      {link.error ? <Banner tone="bad">{link.error}</Banner> : null}

      <div className="or">or with a password</div>
      {password.error ? (
        <Banner tone="bad">
          {password.error}
          {password.unconfirmed && password.email ? (
            <div className="mt8">
              <ResendConfirmation email={password.email} label="Send the confirmation link again" />
            </div>
          ) : null}
        </Banner>
      ) : null}
      <form action={signIn}>
        <input type="hidden" name="next" value={next} />
        <div className="field">
          <label htmlFor="pw-email">Email</label>
          <input
            type="email"
            id="pw-email"
            name="email"
            autoComplete="username"
            required
            defaultValue={password.email}
          />
        </div>
        <div className="field">
          <label htmlFor="pw-password">Password</label>
          <input type="password" id="pw-password" name="password" autoComplete="current-password" required />
        </div>
        <div className="row between">
          <button type="submit" className="btn pri" disabled={signingIn}>
            Sign in
          </button>
          <Link href="/forgot-password" className="linkbtn small">
            Forgot password?
          </Link>
        </div>
      </form>

      <p className="small muted">
        New here?{' '}
        <Link href={signUpHref} className="linkbtn">
          Create a workspace
        </Link>
      </p>
    </>
  );
}
