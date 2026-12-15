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
            Deletion is scheduled for 30 days from now. Until then everyone keeps working as usual and you can
            cancel it at any time.
          </p>
          <p className="mt12">
            After that, the workspace and everything in it are deleted for everyone: projects, prompts,
            answers, reports and the team. The record of who asked for the deletion is kept.
          </p>
        </>
      }
      confirm="Schedule deletion"
      danger
    />
  );
}
