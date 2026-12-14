'use client';

import { useActionState } from 'react';
import { saveNewPassword } from '../actions';
import type { ErrorState } from '../states';
import { Banner } from '../ui';

const NO_ERROR: ErrorState = {};

export function NewPassword({ email }: { email: string }) {
  const [state, save, saving] = useActionState(saveNewPassword, NO_ERROR);
  return (
    <>
      <div>
        <h1 className="auth-title">Choose a new password</h1>
        <p className="muted mt8">
          for <b>{email}</b>
        </p>
      </div>
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}
      <form action={save}>
        {/* Lets password managers save the new password against the right account. */}
        <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
        <div className="field">
          <label htmlFor="new-password">New password</label>
          <input
            type="password"
            id="new-password"
            name="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={72}
            required
            aria-describedby="new-password-hint"
          />
          <span className="hint" id="new-password-hint">
            At least 8 characters.
          </span>
        </div>
        <button type="submit" className="btn pri" disabled={saving}>
          Save password
        </button>
      </form>
    </>
  );
}
