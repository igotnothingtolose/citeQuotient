'use client';

import { useActionState, useState } from 'react';
import { choosePlanAction } from '../../../../(app)/actions';
import type { FormState } from '../../../../(app)/states';
import type { PlanRow } from '../../../../../lib/supabase/database';
import { planPrice, type Currency } from '../../../../../lib/workspaces/plan-prices';
import { Banner } from '../../../ui';

const NOT_YET: FormState = {};

const CURRENCIES: readonly Currency[] = ['INR', 'USD'];

/**
 * The prototype's Plan step: the trial card, then "or pay now" and the plans for this kind of
 * workspace, with the currency switch. A paid plan shows its price but cannot be started until
 * payment opens (step 15); the button says so rather than failing.
 */
export function PlanForm({
  workspaceId,
  trial,
  plans,
  currency: initialCurrency,
}: {
  workspaceId: string;
  trial: PlanRow | null;
  plans: readonly PlanRow[];
  currency: Currency;
}) {
  const [state, formAction, pending] = useActionState(choosePlanAction, NOT_YET);
  const [chosen, setChosen] = useState(trial?.id ?? plans[0]?.id ?? '');
  const [currency, setCurrency] = useState<Currency>(initialCurrency);
  const plan = [trial, ...plans].find((candidate) => candidate?.id === chosen) ?? null;
  const needsPayment = plan !== null && plan.kind !== 'trial' && plan.kind !== 'free';
  const label = !plan
    ? 'Choose a plan'
    : plan.kind === 'trial'
      ? 'Start my trial'
      : plan.kind === 'free'
        ? `Start on ${plan.name}`
        : 'Continue to payment';

  return (
    <form action={formAction} className="stack" noValidate>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}
      {trial ? (
        <label className="plancard">
          <input
            type="radio"
            name="plan"
            value={trial.id}
            className="sr"
            checked={chosen === trial.id}
            onChange={() => setChosen(trial.id)}
          />
          <b>{trial.name}</b>
          <span className="small muted">{trial.blurb}</span>
        </label>
      ) : null}
      {plans.length > 0 ? (
        <>
          <div className="or">or pay now</div>
          <div className="row between">
            <div className="seg" role="group" aria-label="Currency">
              {CURRENCIES.map((code) => (
                <button
                  key={code}
                  type="button"
                  aria-pressed={currency === code}
                  onClick={() => setCurrency(code)}
                >
                  {code}
                </button>
              ))}
            </div>
            <span className="small muted">Monthly prices</span>
          </div>
          <fieldset className="grid g2" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="sr">Plans</legend>
            {plans.map((candidate) => {
              const price = planPrice(candidate, currency);
              return (
                <label key={candidate.id} className="plancard">
                  <input
                    type="radio"
                    name="plan"
                    value={candidate.id}
                    className="sr"
                    checked={chosen === candidate.id}
                    onChange={() => setChosen(candidate.id)}
                  />
                  <b>{candidate.name}</b>
                  <span className="pr" style={{ fontSize: 22 }}>
                    {price.amount}
                    <small>{price.per}</small>
                  </span>
                  <span className="small muted">{candidate.blurb}</span>
                  {price.tax ? <span className="small muted">{price.tax}</span> : null}
                </label>
              );
            })}
          </fieldset>
        </>
      ) : null}
      {needsPayment ? (
        <p className="small muted" role="status">
          Paid plans start with payment, which is not open yet. Start the trial now: your project and its data
          stay when you choose a plan.
        </p>
      ) : null}
      <button type="submit" className="btn pri" disabled={pending || !plan || needsPayment}>
        {label}
      </button>
    </form>
  );
}
