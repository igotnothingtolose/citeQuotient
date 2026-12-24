'use client';

import { PASSCODE_MAX } from '@cq/core';
import { useActionState, useId } from 'react';
import type { FormState } from '../../../../(app)/states';

const NOTHING_YET: FormState = {};

/** The one question a protected view asks. It works without a script too. */
export function PasscodeForm({
  unlock,
}: {
  unlock: (previous: FormState, formData: FormData) => Promise<FormState>;
}) {
  const [state, action, pending] = useActionState(unlock, NOTHING_YET);
  const id = useId();
  return (
    <form action={action} className="mt16">
      <div className="field">
        <label htmlFor={id}>Passcode</label>
        <input
          id={id}
          name="passcode"
          type="password"
          autoComplete="off"
          maxLength={PASSCODE_MAX}
          required
          aria-invalid={state.error ? true : undefined}
          aria-describedby={state.error ? `${id}-error` : undefined}
        />
        {state.error ? (
          <p id={`${id}-error`} className="err small" role="alert">
            {state.error}
          </p>
        ) : null}
      </div>
      <button type="submit" className="btn acc" disabled={pending}>
        {pending ? 'Checking…' : 'View dashboard'}
      </button>
    </form>
  );
}
