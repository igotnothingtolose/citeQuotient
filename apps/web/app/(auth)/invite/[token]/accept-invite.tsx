'use client';

import { useActionState } from 'react';
import { acceptInviteAction } from '../../../(app)/actions';
import type { FormState } from '../../../(app)/states';
import { Banner } from '../../ui';

const NOT_YET: FormState = {};

/** "Accept the invite": joins the workspace and opens it. */
export function AcceptInvite({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(acceptInviteAction, NOT_YET);
  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="token" value={token} />
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}
      <button type="submit" className="btn pri" disabled={pending}>
        Accept the invite
      </button>
    </form>
  );
}
