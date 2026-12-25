'use client';

import { checkGstin, GST_STATES, GST_PERCENT, gstinProblem, stateName } from '@cq/billing';
import { useId, useState } from 'react';
import { saveBillingDetailsAction } from '../../../actions';
import { Modal } from '../../../shell/dialog';
import { useFormDialog } from '../../../shell/form-dialog';

export interface DetailsFormProps {
  readonly workspaceId: string;
  /** An Indian customer has a state and may have a GSTIN. */
  readonly india: boolean;
  readonly country: string;
  /** Our own state, for the words on the tax; null until the founders have entered it. */
  readonly sellerState: string | null;
  readonly start: {
    readonly legalName: string;
    readonly address: string;
    readonly state: string;
    readonly gstin: string;
  };
}

const STATES = Object.entries(GST_STATES).sort(([, a], [, b]) => a.localeCompare(b, 'en-GB'));

/** Who the invoices are made out to, and in India the state that decides the tax (F8-09, F8-17). */
export function EditDetails({
  label = 'Edit details',
  className = 'btn sm',
  ...details
}: DetailsFormProps & { label?: string; className?: string }) {
  const { dialog, open, close, submit, pending, notice, error } = useFormDialog(saveBillingDetailsAction);
  const id = useId();
  return (
    <>
      <button type="button" className={className} onClick={open}>
        {label}
      </button>
      {notice ? (
        <span className="small muted" role="status">
          {notice}
        </span>
      ) : null}
      <Modal
        dialogRef={dialog}
        title="Billing details"
        footer={
          <>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" form={`${id}f`} className="btn pri" disabled={pending}>
              {pending ? 'Saving…' : 'Save'}
            </button>
          </>
        }
      >
        <form id={`${id}f`} onSubmit={submit}>
          <input type="hidden" name="workspaceId" value={details.workspaceId} />
          <DetailsFields {...details} />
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

export function DetailsFields({ india, country, sellerState, start }: DetailsFormProps) {
  const [gstin, setGstin] = useState(start.gstin);
  const [state, setState] = useState(start.state);
  const id = useId();
  const check = gstin.trim() ? checkGstin(gstin) : null;
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}n`}>Legal name</label>
        <input
          id={`${id}n`}
          type="text"
          name="legalName"
          defaultValue={start.legalName}
          maxLength={200}
          autoComplete="organization"
          required
        />
        <span className="hint">The business the invoices are made out to.</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}a`}>Address</label>
        <textarea
          id={`${id}a`}
          name="address"
          rows={3}
          defaultValue={start.address}
          maxLength={500}
          autoComplete="street-address"
          required
        />
      </div>
      {india ? (
        <>
          <div className="field">
            <label htmlFor={`${id}g`}>GSTIN</label>
            <input
              id={`${id}g`}
              type="text"
              name="gstin"
              className="mono"
              value={gstin}
              maxLength={20}
              spellCheck={false}
              autoComplete="off"
              aria-describedby={`${id}gh`}
              aria-invalid={check !== null && !check.ok}
              onChange={(event) => {
                const typed = event.target.value.toUpperCase();
                setGstin(typed);
                // Its first two digits are the state it is registered in.
                const read = checkGstin(typed);
                if (read.ok) setState(read.stateCode);
              }}
            />
            <span id={`${id}gh`} className="hint">
              {check === null
                ? 'Optional. Indian businesses get input tax credit with a GSTIN.'
                : check.ok
                  ? `Format valid · state code ${check.stateCode} (${stateName(check.stateCode)})`
                  : gstinProblem(check.reason)}
            </span>
          </div>
          <div className="field">
            <label htmlFor={`${id}s`}>State</label>
            <select
              id={`${id}s`}
              name="state"
              value={state}
              onChange={(event) => setState(event.target.value)}
              required
            >
              <option value="" disabled>
                Choose a state
              </option>
              {STATES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </>
      ) : null}
      {!india || (state && sellerState) ? (
        <div className="callout small">
          {!india
            ? `Billing country: ${country}. Invoices carry no GST, with the export wording under our Letter of Undertaking.`
            : state === sellerState
              ? `Same state as us (${stateName(state)}): invoices split tax into CGST ${GST_PERCENT / 2}% and SGST ${GST_PERCENT / 2}%.`
              : `Place of supply ${stateName(state)}; we’re in ${stateName(sellerState!)}: invoices show IGST ${GST_PERCENT}%.`}
        </div>
      ) : null}
    </>
  );
}
