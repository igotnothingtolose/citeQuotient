'use client';

import { useActionState, useId } from 'react';
import type { PlanChoices } from '../../../../../lib/billing/choices';
import { changePlanAction } from '../../../actions';
import { Modal } from '../../../shell/dialog';
import { NOTHING_YET, sendForm, useFormDialog } from '../../../shell/form-dialog';
import { EditDetails, type DetailsFormProps } from './details-form';
import { ChoiceFields, PlanPicker, usePlanChoice, type Picked } from './plan-picker';

/** "Change plan" for a plan that is paid for (F8-13): a bigger one now, a smaller one at the renewal. */
export function ChangePlan({
  workspaceId,
  plans,
  current,
}: {
  workspaceId: string;
  plans: readonly PlanChoices[];
  current: Picked;
}) {
  const { dialog, open, close, submit, pending, notice, error } = useFormDialog(changePlanAction);
  const picking = usePlanChoice(plans, current);
  const { choice } = picking;
  const id = useId();
  return (
    <>
      <button type="button" className="btn pri" onClick={open}>
        Change plan
      </button>
      {notice ? (
        <span className="small muted" role="status">
          {notice}
        </span>
      ) : null}
      <Modal
        dialogRef={dialog}
        title="Change plan"
        wide
        footer={
          <>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              form={`${id}f`}
              className="btn pri"
              disabled={pending || !choice || choice.does === 'nothing'}
            >
              {pending ? 'One moment…' : (choice?.button ?? 'Current plan')}
            </button>
          </>
        }
      >
        <form id={`${id}f`} onSubmit={submit}>
          {choice ? <ChoiceFields workspaceId={workspaceId} choice={choice} /> : null}
          <PlanPicker picking={picking} />
          {error ? (
            <div className="banner bad mt12" role="alert">
              <div className="t">{error}</div>
            </div>
          ) : null}
        </form>
      </Modal>
    </>
  );
}

/**
 * The plans on the page itself, for a workspace that pays for none yet, or no longer does. The invoice
 * needs its details before anything is paid.
 */
export function ChoosePlan({
  workspaceId,
  plans,
  start,
  open,
  details,
}: {
  workspaceId: string;
  plans: readonly PlanChoices[];
  start: Picked;
  /** Whether payment is open at all. */
  open: boolean;
  /** What the details form starts from while there are none; null once they are in. */
  details: DetailsFormProps | null;
}) {
  const [state, send, pending] = useActionState(changePlanAction, NOTHING_YET);
  const picking = usePlanChoice(plans, start);
  const { choice } = picking;
  if (!choice) return null;
  return (
    <div>
      <PlanPicker picking={picking} />
      {open ? (
        <div className="row mt16">
          {details ? (
            <>
              <EditDetails {...details} label="Add billing details" className="btn pri" />
              <span className="small muted">The invoice is made out to them. Payment comes next.</span>
            </>
          ) : (
            <form onSubmit={sendForm(send)} className="row">
              <ChoiceFields workspaceId={workspaceId} choice={choice} />
              <button type="submit" className="btn pri" disabled={pending || choice.does === 'nothing'}>
                {pending ? 'One moment…' : choice.button}
              </button>
              {state.error ? (
                <span className="err" role="alert">
                  {state.error}
                </span>
              ) : null}
            </form>
          )}
        </div>
      ) : null}
    </div>
  );
}
