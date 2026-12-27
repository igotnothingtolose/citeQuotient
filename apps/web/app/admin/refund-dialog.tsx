'use client';

import type { AdminPayment } from '../../lib/admin/payments';
import { refundAction } from './actions';
import { Field, FormDialog } from './workspace-forms';

/** Giving money back is one of us deciding it (step 15 section 4.10): how much, why, and whether the plan ends. */
export function RefundDialog({
  payment: { id, workspace, description, total, currency, planRuns },
  left,
}: {
  payment: AdminPayment;
  /** What can still go back. */
  left: string;
}) {
  return (
    <FormDialog
      label="Refund"
      title={`Give money back to ${workspace}`}
      confirm="Give back"
      action={refundAction}
      about={{ payment: id }}
    >
      {({ values, field }, ids) => (
        <div className="stack">
          <p className="small">
            {total} for {description}. It goes back the way it was paid and arrives in about a week. Razorpay
            keeps its fee and the GST on it.
          </p>
          <Field id={`${ids}-amount`} label={`Amount in ${currency}, tax included`} hint={`Up to ${left}.`}>
            <input
              id={`${ids}-amount`}
              type="text"
              inputMode="decimal"
              name="amount"
              required
              autoComplete="off"
              defaultValue={values?.amount ?? left}
              aria-invalid={field === 'amount' ? true : undefined}
            />
          </Field>
          <Field
            id={`${ids}-reason`}
            label="Reason"
            hint="The credit note prints it, for the customer to read."
          >
            <input
              id={`${ids}-reason`}
              type="text"
              name="reason"
              required
              maxLength={200}
              autoComplete="off"
              defaultValue={values?.reason}
              aria-invalid={field === 'reason' ? true : undefined}
            />
          </Field>
          {planRuns ? (
            <label className="check">
              <input type="checkbox" name="end_plan" defaultChecked={values?.end_plan === 'on'} />
              <span>
                <b>End the plan too</b>
                <br />
                <span className="small muted">
                  Tracking stops at once, and the workspace is kept for 30 days. If the money was for the next
                  period, the plan runs to the end of this one.
                </span>
              </span>
            </label>
          ) : null}
        </div>
      )}
    </FormDialog>
  );
}
