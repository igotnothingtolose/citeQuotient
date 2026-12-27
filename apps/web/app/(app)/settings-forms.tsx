'use client';

import { useActionState } from 'react';
import { cancelDeletionAction, requestDeletionAction } from './actions';
import { ConfirmButton } from './shell/dialog';
import type { FormState } from './states';

const NOTHING_YET: FormState = {};

/** "Cancel deletion", for the Owner, in the banner every page shows while deletion is scheduled. */
export function CancelDeletion({ workspaceId }: { workspaceId: string }) {
  const [state, formAction, pending] = useActionState(cancelDeletionAction, NOTHING_YET);
  return (
    <form action={formAction} className="row nowrap" style={{ gap: 8 }}>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <button type="submit" className="btn sm" disabled={pending}>
        Cancel deletion
      </button>
      {state.error ? (
        <span className="err small" role="alert">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

/** "Delete this workspace" (SP-33): asks first, then schedules deletion after 30 days' notice. */
export function DeleteWorkspace({ workspaceId, name }: { workspaceId: string; name: string }) {
  return (
    <ConfirmButton
      action={requestDeletionAction}
      fields={{ workspaceId }}
      label="Delete this workspace"
      className="btn danger"
      icon="trash"
      title={`Delete ${name}?`}
      text={
        <>
          <p>
            Deletion is scheduled for 30 days from now. Tracking, audits, reports and alerts stop today, the
            links you shared show your contact details instead, and a paid plan is not renewed. Until then
            everyone can open what is here, and you can cancel the deletion at any time.
          </p>
          <p className="mt12">
            After that, the workspace and everything in it are deleted for everyone: projects, prompts,
            answers, reports and the team. Only our invoices to you and the audit log are kept. Until that day
            you can download a copy of your data on the billing page.
          </p>
        </>
      }
      confirm="Schedule deletion"
      danger
    />
  );
}
