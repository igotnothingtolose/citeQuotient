'use client';

import { useActionState } from 'react';
import { sourcePageAction } from '../../../../../actions';
import { Icon, type IconName } from '../../../../../shell/icons';
import type { FormState } from '../../../../../states';

export interface PageButton {
  /** What the action is asked for. */
  readonly intent: 'fix' | 'names_us' | 'undo' | 'check';
  readonly label: string;
  readonly icon?: IconName;
  readonly ghost?: boolean;
  readonly disabled?: boolean;
  /** Which page it is about, for a screen reader that hears the button alone. */
  readonly about: string;
}

const NOTHING_YET: FormState = {};

/** What a person can do about a cited page: one form, whose buttons say what is asked (step 12). */
export function PageButtons({
  workspaceId,
  projectId,
  pageId,
  buttons,
}: {
  workspaceId: string;
  projectId: string;
  pageId: string;
  buttons: readonly PageButton[];
}) {
  const [state, action, pending] = useActionState(sourcePageAction, NOTHING_YET);
  return (
    <form action={action} className="row" style={{ gap: 6 }}>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="pageId" value={pageId} />
      {buttons.map(({ intent, label, icon, ghost, disabled, about }) => (
        <button
          key={intent}
          type="submit"
          name="intent"
          value={intent}
          className={ghost ? 'btn sm ghost' : 'btn sm'}
          disabled={pending || disabled}
        >
          {icon ? <Icon name={icon} size={16} /> : null}
          {label}
          <span className="sr">: {about}</span>
        </button>
      ))}
      <span className={state.error ? 'err small' : 'small muted'} role={state.error ? 'alert' : 'status'}>
        {state.error ?? state.notice ?? ''}
      </span>
    </form>
  );
}
