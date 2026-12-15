'use client';

import { useActionState, useState } from 'react';
import { createWorkspaceAction } from '../../../(app)/actions';
import type { WorkspaceFormState } from '../../../(app)/states';
import { Banner, FieldError } from '../../ui';

const NOT_YET: WorkspaceFormState = {};

/** The prototype's two choice cards, then the name; plus the billing country the database needs. */
export function WorkspaceForm({
  countries,
  defaultCountry,
}: {
  countries: ReadonlyArray<{ readonly code: string; readonly name: string }>;
  defaultCountry: string;
}) {
  const [state, formAction, pending] = useActionState(createWorkspaceAction, NOT_YET);
  const [type, setType] = useState(state.values?.type === 'brand' ? 'brand' : 'agency');
  const agency = type === 'agency';
  const country = state.values?.country || defaultCountry;
  // React resets the form once its action ends: each control goes back to its default. So the
  // cards' defaults follow the choice (React does not keep a controlled radio's default in step),
  // and the country menu is drawn again with the country that came back (React does not apply a
  // new defaultValue to a select already on the page).
  return (
    <form action={formAction} className="stack" noValidate>
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}
      <fieldset className="grid g2" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr">Workspace type</legend>
        <label className="plancard">
          <input
            type="radio"
            name="type"
            value="agency"
            className="sr"
            defaultChecked={agency}
            onChange={() => setType('agency')}
          />
          <b>Agency</b>
          <span className="small muted">
            I manage AI visibility for clients. Client projects, a client switcher, white-label audits and
            reports.
          </span>
        </label>
        <label className="plancard">
          <input
            type="radio"
            name="type"
            value="brand"
            className="sr"
            defaultChecked={!agency}
            onChange={() => setType('brand')}
          />
          <b>Brand</b>
          <span className="small muted">I track my own brand. One project, no client switcher.</span>
        </label>
      </fieldset>
      <FieldError id="type-error" message={state.fields?.type} />
      <div className="field">
        <label htmlFor="ws-name">{agency ? 'Agency name' : 'Company name'}</label>
        <input
          id="ws-name"
          type="text"
          name="name"
          required
          maxLength={120}
          autoComplete="organization"
          placeholder={agency ? 'Acme Digital' : 'Acme'}
          defaultValue={state.values?.name}
          aria-invalid={state.fields?.name ? true : undefined}
          aria-describedby={state.fields?.name ? 'name-error' : undefined}
        />
        <FieldError id="name-error" message={state.fields?.name} />
      </div>
      <div className="field">
        <label htmlFor="ws-country">Billing country</label>
        <select
          key={country}
          id="ws-country"
          name="country"
          required
          defaultValue={country}
          aria-invalid={state.fields?.country ? true : undefined}
          aria-describedby="country-hint"
        >
          <option value="" disabled>
            Choose a country
          </option>
          {countries.map((country) => (
            <option key={country.code} value={country.code}>
              {country.name}
            </option>
          ))}
        </select>
        {state.fields?.country ? (
          <span className="err" id="country-hint">
            {state.fields.country}
          </span>
        ) : (
          <span className="hint" id="country-hint">
            Where you will be billed. It decides the currency and the tax on invoices.
          </span>
        )}
      </div>
      <button type="submit" className="btn pri" disabled={pending}>
        Create workspace
      </button>
    </form>
  );
}
