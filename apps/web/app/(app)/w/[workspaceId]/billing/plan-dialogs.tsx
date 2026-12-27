'use client';

import { Fragment, useId } from 'react';
import type { DataCopy } from '../../../../../lib/billing/export';
import { CANCEL_REASONS } from '../../../../../lib/billing/reasons';
import type { PlanStanding } from '../../../../../lib/billing/standing';
import { cancelPlanAction, changePlanAction } from '../../../actions';
import { Modal } from '../../../shell/dialog';
import { useFormDialog } from '../../../shell/form-dialog';
import { Icon } from '../../../shell/icons';
import { DataCopyButton } from './data-card';

/** "Cancel plan" (F8-13): one button, no phone call, and access until the end of what is paid for. */
export function CancelPlan({
  workspaceId,
  until,
  ends,
  copy,
}: {
  workspaceId: string;
  /** The last day of what is paid for. */
  until: string | null;
  ends: NonNullable<PlanStanding['can']['cancel']>;
  /** Of the workspace's data; null when it cannot be downloaded here. */
  copy: DataCopy | null;
}) {
  const { dialog, open, close, submit, pending, error } = useFormDialog(cancelPlanAction);
  const id = useId();
  return (
    <>
      <button type="button" className="btn ghost" onClick={open}>
        Cancel plan
      </button>
      <Modal
        dialogRef={dialog}
        title="Cancel your plan"
        footer={
          <>
            <button type="button" className="btn" onClick={close}>
              Keep my plan
            </button>
            {copy ? <DataCopyButton workspaceId={workspaceId} copy={copy} short /> : null}
            <button type="submit" form={`${id}f`} className="btn pri" disabled={pending}>
              {pending ? 'Cancelling…' : ends === 'now' ? 'Cancel now' : 'Cancel at period end'}
            </button>
          </>
        }
      >
        <form id={`${id}f`} onSubmit={submit}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          {ends === 'at_end' ? (
            <p>
              Your plan ends at the end of the period that is paid for. You keep full access until{' '}
              <b>{until}</b>, and nothing more is charged.
            </p>
          ) : ends === 'now' ? (
            <p>
              The renewal was not paid, so your plan ends today and tracking stops. You owe nothing for the
              days since.
            </p>
          ) : (
            <p>
              Your bank is being asked for this period’s payment. If it goes through you keep full access
              until <b>{until}</b>; if not, your plan ends then. Nothing more is charged after that.
            </p>
          )}
          <fieldset style={{ border: 0, padding: 0, margin: '16px 0 0' }}>
            <legend className="lbl mb8" style={{ padding: 0 }}>
              Why are you cancelling?{' '}
              <span className="muted" style={{ fontWeight: 400 }}>
                Optional
              </span>
            </legend>
            {CANCEL_REASONS.map((reason) => (
              <label key={reason} className="check">
                <input type="radio" name="reason" value={reason} />
                <span>{reason}</span>
              </label>
            ))}
          </fieldset>
          <div className="callout mt12 small">
            <Icon name="download" size={15} /> <b>Your data:</b>{' '}
            {copy
              ? 'export every project’s metrics, prompts and fixes as CSV, with your reports. Raw answers stay in the app and in reports. '
              : ''}
            {copy ? 'Everything' : 'it'} is kept for 30 days after the plan ends. Then the account closes and
            the data is deleted, with notice by email. Clients’ links and reports stop when the plan ends.
          </div>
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

const WAYS: Readonly<Record<'india' | 'abroad', readonly (readonly [name: string, what: string])[]>> = {
  india: [
    ['UPI AutoPay', 'Approve a mandate in your UPI app'],
    ['Card', 'Debit or credit card, saved with Razorpay'],
    ['e-mandate', 'Net banking mandate for larger amounts'],
  ],
  abroad: [['Card', 'Debit or credit card, saved with Razorpay']],
};

/** "Change" beside how the plan is paid: another card or mandate, set up on Razorpay's page. */
export function ChangeMethod({
  workspaceId,
  rupees,
  label = 'Change',
  className = 'linkbtn',
}: {
  workspaceId: string;
  rupees: boolean;
  label?: string;
  className?: string;
}) {
  const { dialog, open, close, submit, pending, error } = useFormDialog(changePlanAction);
  const id = useId();
  return (
    <>
      <button type="button" className={className} onClick={open}>
        {label}
      </button>
      <Modal
        dialogRef={dialog}
        title="Change how you pay"
        footer={
          <>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" form={`${id}f`} className="btn pri" disabled={pending}>
              {pending ? 'One moment…' : 'Continue to Razorpay'}
            </button>
          </>
        }
      >
        <form id={`${id}f`} onSubmit={submit}>
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="does" value="pay" />
          <input type="hidden" name="kind" value="method" />
          <p className="small muted mb12">
            Razorpay opens to set up the new method, which takes over from the next renewal. Your{' '}
            {rupees ? 'card or UPI details' : 'card details'} never pass through us.
          </p>
          <dl className="kv">
            {WAYS[rupees ? 'india' : 'abroad'].map(([name, what]) => (
              <Fragment key={name}>
                <dt>{name}</dt>
                <dd>{what}</dd>
              </Fragment>
            ))}
          </dl>
          <p className="small muted mt12">
            Razorpay may take a small amount to check the method, and gives it back.
          </p>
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
