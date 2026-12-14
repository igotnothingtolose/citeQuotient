'use client';

import { useActionState, type ReactNode } from 'react';
import { continueWithGoogle, resendConfirmationEmail } from './actions';
import type { ErrorState, SentState } from './states';

/** A message above or below a form: errors are announced at once, notices politely. */
export function Banner({ tone, children }: { tone: 'bad' | 'info' | 'acc'; children: ReactNode }) {
  return (
    <div className={`banner ${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <div className="t">{children}</div>
    </div>
  );
}

/** The prototype's mark for the Google button. */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M12 12h7" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

const NO_ERROR: ErrorState = {};

/** "Continue with Google" or "Sign up with Google": a form, so it works before scripts load. */
export function GoogleButton({ label, next }: { label: string; next: string }) {
  const [state, action, pending] = useActionState(continueWithGoogle, NO_ERROR);
  return (
    <form action={action}>
      <input type="hidden" name="next" value={next} />
      <button type="submit" className="oauth" disabled={pending}>
        <GoogleMark />
        {label}
      </button>
      {state.error ? (
        <div className="mt12">
          <Banner tone="bad">{state.error}</Banner>
        </div>
      ) : null}
    </form>
  );
}

const NOTHING_SENT: SentState = {};

/** Sends the sign-up confirmation link again (password sign-ups only). */
export function ResendConfirmation({ email, label }: { email: string; label: string }) {
  const [state, action, pending] = useActionState(resendConfirmationEmail, NOTHING_SENT);
  if (state.sentTo) {
    return (
      <p className="small" role="status">
        We sent a new link to <b>{state.sentTo}</b>.
      </p>
    );
  }
  return (
    <form action={action}>
      <input type="hidden" name="email" value={email} />
      <button type="submit" className="linkbtn" disabled={pending}>
        {label}
      </button>
      {state.error ? (
        <p className="small mt8" role="alert">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}

/** A field's validation message, tied to its input through aria-describedby. */
export function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message ? (
    <span className="err" id={id}>
      {message}
    </span>
  ) : null;
}
