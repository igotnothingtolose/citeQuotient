'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { createAccount } from '../actions';
import type { SignUpState } from '../states';
import { Banner, FieldError, GoogleButton, ResendConfirmation } from '../ui';

const STEPS = ['Account', 'Workspace', 'Plan', 'First audit'] as const;
const NOT_YET: SignUpState = {};

function Steps() {
  return (
    <div className="steps">
      {STEPS.map((step, index) => (
        <span
          key={step}
          className={index === 0 ? 'on' : undefined}
          aria-current={index === 0 ? 'step' : undefined}
        >
          <i>{index + 1}</i>
          {step}
        </span>
      ))}
    </div>
  );
}

/** The prototype's "Create your account" step, with the purpose and consent SP-33 requires. */
export function SignUp({
  next,
  google,
  purpose,
}: {
  next: string;
  google: boolean;
  purpose: { title: string; text: string };
}) {
  const [state, create, creating] = useActionState(createAccount, NOT_YET);
  const [dismissed, setDismissed] = useState<SignUpState | null>(null);
  const fields = state.fields ?? {};
  const signInHref = next === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(next)}`;
  const invalid = (name: keyof typeof fields) => (fields[name] ? true : undefined);
  const describedBy = (name: keyof typeof fields, hint?: string) =>
    [fields[name] ? `signup-${name}-error` : null, hint ?? null].filter(Boolean).join(' ') || undefined;

  if (state.sent && state !== dismissed) {
    const { email, method } = state.sent;
    return (
      <>
        <Steps />
        <div>
          <h1 className="auth-title">Check your inbox</h1>
          <p className="muted mt8">
            {method === 'password' ? 'We sent a link to confirm ' : 'We sent a sign-in link to '}
            <b>{email}</b>. It works once and expires in 15 minutes.
          </p>
        </div>
        <div className="row mt24">
          {method === 'password' ? <ResendConfirmation email={email} label="Send it again" /> : null}
          <button type="button" className="btn ghost" onClick={() => setDismissed(state)}>
            Use another email
          </button>
        </div>
        <p className="small muted">
          Already have an account with this address?{' '}
          <Link href={signInHref} className="linkbtn">
            Sign in
          </Link>
        </p>
      </>
    );
  }

  return (
    <>
      <Steps />
      <div>
        <h1 className="auth-title">Create your account</h1>
        <p className="muted mt8">Free for 14 days. No card.</p>
      </div>
      {google ? (
        <>
          <GoogleButton label="Sign up with Google" next={next} />
          <div className="or">or with email</div>
        </>
      ) : null}
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}

      <form action={create}>
        <input type="hidden" name="next" value={next} />
        <div className="field">
          <label htmlFor="signup-name">Your name</label>
          <input
            type="text"
            id="signup-name"
            name="name"
            autoComplete="name"
            required
            maxLength={100}
            defaultValue={state.values?.name}
            aria-invalid={invalid('name')}
            aria-describedby={describedBy('name')}
          />
          <FieldError id="signup-name-error" message={fields.name} />
        </div>
        <div className="field">
          <label htmlFor="signup-email">Work email</label>
          <input
            type="email"
            id="signup-email"
            name="email"
            autoComplete="email"
            required
            defaultValue={state.values?.email}
            aria-invalid={invalid('email')}
            aria-describedby={describedBy('email', 'signup-email-hint')}
          />
          <span className="hint" id="signup-email-hint">
            One free workspace per email domain.
          </span>
          <FieldError id="signup-email-error" message={fields.email} />
        </div>
        <div className="field">
          <label htmlFor="signup-password">Password</label>
          <input
            type="password"
            id="signup-password"
            name="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={72}
            aria-invalid={invalid('password')}
            aria-describedby={describedBy('password', 'signup-password-hint')}
          />
          <span className="hint" id="signup-password-hint">
            At least 8 characters. Or skip it and use magic links.
          </span>
          <FieldError id="signup-password-error" message={fields.password} />
        </div>

        <div className="callout small mb8">
          <b>{purpose.title}</b>
          <p className="muted mt8">{purpose.text}</p>
        </div>
        <label className="check">
          <input
            type="checkbox"
            name="consent"
            value="yes"
            required
            aria-invalid={invalid('consent')}
            aria-describedby={describedBy('consent')}
          />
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
        {fields.consent ? (
          <div className="field">
            <FieldError id="signup-consent-error" message={fields.consent} />
          </div>
        ) : null}

        <button type="submit" className="btn pri" disabled={creating}>
          Continue
        </button>
      </form>

      <p className="small muted">
        Already have an account?{' '}
        <Link href={signInHref} className="linkbtn">
          Sign in
        </Link>
      </p>
    </>
  );
}
