'use client';

import type { Currency } from '@cq/billing';
import type { CurrencyLine } from '../../lib/admin/billing';
import type { SellerDetailsRow } from '../../lib/supabase/database';
import { currencyAction, letterAction, sellerAction } from './actions';
import { Field, FormDialog } from './workspace-forms';

/* The founders' billing forms on /admin (step 15 sections 4.3 and 4.10). */

/** Our own company, as every invoice names it (F8-09, F8-17). */
export function SellerDialog({ seller }: { seller: SellerDetailsRow | null }) {
  return (
    <FormDialog
      label={seller ? 'Edit' : 'Enter our details'}
      title="Our company, as invoices name it"
      confirm="Save"
      action={sellerAction}
      about={{}}
      className="btn sm"
    >
      {({ values, field }, ids) => (
        <div className="stack">
          <p className="small muted">
            Copy them from the registration certificate. An invoice that is written already keeps what it
            says.
          </p>
          <Field id={`${ids}-name`} label="Legal name">
            <input
              id={`${ids}-name`}
              type="text"
              name="legal_name"
              required
              maxLength={200}
              autoComplete="off"
              defaultValue={values?.legal_name ?? seller?.legal_name}
            />
          </Field>
          <Field id={`${ids}-address`} label="Address" hint="With the city and the PIN code.">
            <textarea
              id={`${ids}-address`}
              name="address"
              required
              rows={3}
              maxLength={500}
              autoComplete="off"
              defaultValue={values?.address ?? seller?.address}
            />
          </Field>
          <Field
            id={`${ids}-gstin`}
            label="GSTIN"
            hint="Its first two digits are our state, which decides CGST and SGST or IGST."
          >
            <input
              id={`${ids}-gstin`}
              type="text"
              name="gstin"
              required
              autoComplete="off"
              defaultValue={values?.gstin ?? seller?.gstin}
              aria-invalid={field === 'gstin' ? true : undefined}
            />
          </Field>
          <Field id={`${ids}-sac`} label="SAC" hint="The code of our service that the accountant confirmed.">
            <input
              id={`${ids}-sac`}
              type="text"
              inputMode="numeric"
              name="sac"
              required
              autoComplete="off"
              defaultValue={values?.sac ?? seller?.sac}
            />
          </Field>
          <Field
            id={`${ids}-email`}
            label="Billing email"
            hint="On every invoice. Answers to our emails about a plan go there too."
          >
            <input
              id={`${ids}-email`}
              type="email"
              name="email"
              required
              autoComplete="off"
              defaultValue={values?.email ?? seller?.email}
            />
          </Field>
        </div>
      )}
    </FormDialog>
  );
}

/** A financial year's Letter of Undertaking, without which no export is invoiced (F8-10). */
export function LetterDialog({ year }: { year: string }) {
  return (
    <FormDialog
      label="Enter one"
      title="Letter of Undertaking"
      confirm="Save"
      action={letterAction}
      about={{}}
      className="btn sm"
    >
      {({ values, field }, ids) => (
        <div className="stack">
          <p className="small muted">
            Filed on the GST portal (form RFD-11), once for each financial year. Invoices to customers abroad
            quote its reference number in place of tax.
          </p>
          <Field id={`${ids}-year`} label="Financial year">
            <input
              id={`${ids}-year`}
              type="text"
              name="year"
              required
              autoComplete="off"
              defaultValue={values?.year ?? year}
              aria-invalid={field === 'lut' ? true : undefined}
            />
          </Field>
          <Field
            id={`${ids}-arn`}
            label="Reference number (ARN)"
            hint="15 letters and digits, on the acknowledgement."
          >
            <input
              id={`${ids}-arn`}
              type="text"
              name="arn"
              required
              autoComplete="off"
              defaultValue={values?.arn}
              aria-invalid={field === 'lut' ? true : undefined}
            />
          </Field>
        </div>
      )}
    </FormDialog>
  );
}

/** Lets a workspace pay in another currency than its country's (section 4.10). */
export function CurrencyDialog({
  choices,
  currencies,
}: {
  choices: readonly CurrencyLine[];
  currencies: readonly Currency[];
}) {
  return (
    <FormDialog
      label="Make an exception"
      title="Another currency for a workspace"
      confirm="Set currency"
      action={currencyAction}
      about={{}}
      className="btn sm"
    >
      {({ values, field }, ids) => (
        <div className="stack">
          <p className="small muted">
            Its billing page then shows the prices in that currency. The tax stays that of its country: a
            customer in India pays GST on dollars too, and Razorpay may refuse a card that was issued in
            India.
          </p>
          <Field
            id={`${ids}-workspace`}
            label="Workspace"
            hint="Those that have a plan and have not paid for one."
          >
            <select
              key={values?.workspace}
              id={`${ids}-workspace`}
              name="workspace"
              defaultValue={values?.workspace ?? ''}
              aria-invalid={field === 'workspace' ? true : undefined}
            >
              <option value="">Choose one</option>
              {choices.map(({ workspaceId, workspace, country, usual }) => (
                <option key={workspaceId} value={workspaceId}>
                  {`${workspace} (${country}, ${usual})`}
                </option>
              ))}
            </select>
          </Field>
          <Field id={`${ids}-currency`} label="Currency">
            <select
              key={values?.currency}
              id={`${ids}-currency`}
              name="currency"
              defaultValue={values?.currency ?? 'USD'}
              aria-invalid={field === 'currency' ? true : undefined}
            >
              {currencies.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
    </FormDialog>
  );
}
