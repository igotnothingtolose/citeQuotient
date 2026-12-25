'use client';

import Link from 'next/link';
import { useActionState, useState, type ReactNode } from 'react';
import { choosePlanAction } from '../../../../(app)/actions';
import type { FormState } from '../../../../(app)/states';
import type { PlanChoices } from '../../../../../lib/billing/choices';
import type { PlanRow } from '../../../../../lib/supabase/database';
import { Banner } from '../../../ui';

const NOT_YET: FormState = {};

type Starts = Pick<PlanRow, 'id' | 'name' | 'blurb'>;

/**
 * The prototype's Plan step: the trial card, then "or pay now" and the plans for this kind of
 * workspace, by the month or by the year, in the currency of its billing country. A paid plan goes on
 * to its payment; while payment is not open the button says so rather than failing.
 */
export function PlanForm({
  workspaceId,
  trial,
  free,
  plans,
  open,
  start,
}: {
  workspaceId: string;
  trial: Starts | null;
  free: Starts | null;
  plans: readonly PlanChoices[];
  /** Whether a paid plan can be paid for. */
  open: boolean;
  /** What was picked before, for somebody who comes back from the payment. */
  start: { readonly planId: string | null; readonly annual: boolean };
}) {
  const [state, formAction, pending] = useActionState(choosePlanAction, NOT_YET);
  const offered = [trial?.id, free?.id, ...plans.map(({ planId }) => planId)].filter(
    (id) => id !== undefined,
  );
  const [chosen, setChosen] = useState(offered.find((id) => id === start.planId) ?? offered[0] ?? '');
  const [annual, setAnnual] = useState(start.annual);
  const paid = plans.some(({ planId }) => planId === chosen);

  const card = (id: string, children: ReactNode) => (
    <label key={id} className="plancard">
      <input
        type="radio"
        name="plan"
        value={id}
        className="sr"
        checked={chosen === id}
        onChange={() => setChosen(id)}
      />
      {children}
    </label>
  );

  return (
    <form action={formAction} className="stack" noValidate>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}
      {trial
        ? card(
            trial.id,
            <>
              <b>{trial.name}</b>
              <span className="small muted">{trial.blurb}</span>
            </>,
          )
        : null}
      {free || plans.length > 0 ? (
        <>
          <div className="or">or pay now</div>
          <div className="row between">
            <div className="seg" role="group" aria-label="Pay by">
              <button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)}>
                Monthly
              </button>
              <button type="button" aria-pressed={annual} onClick={() => setAnnual(true)}>
                Annual · 2 months free
              </button>
            </div>
          </div>
          <fieldset className="grid g2" style={{ border: 0, padding: 0, marginInline: 0, marginBottom: 0 }}>
            <legend className="sr">Plans</legend>
            {free
              ? card(
                  free.id,
                  <>
                    <b>{free.name}</b>
                    <span className="pr" style={{ fontSize: 22 }}>
                      Free
                    </span>
                    <span className="small muted">{free.blurb}</span>
                  </>,
                )
              : null}
            {plans.map((plan) => {
              const shown = (annual ? plan.year : plan.month) ?? plan.month ?? plan.year;
              return shown
                ? card(
                    plan.planId,
                    <>
                      <b>{plan.name}</b>
                      <span className="pr" style={{ fontSize: 22 }}>
                        {shown.price}
                        <small>{shown.per}</small>
                      </span>
                      {shown.founding ? <span className="tag acc long">{shown.founding}</span> : null}
                      <span className="small muted">{plan.blurb}</span>
                      {shown.tax ? <span className="small muted">{shown.tax}</span> : null}
                    </>,
                  )
                : null;
            })}
          </fieldset>
        </>
      ) : null}
      {paid && !open ? (
        <p className="small muted" role="status">
          Paid plans start with payment, which is not open yet. Start the trial now: your project and its data
          stay when you choose a plan.
        </p>
      ) : null}
      {paid && open ? (
        <Link
          href={`/workspaces/${workspaceId}/payment?plan=${chosen}&by=${annual ? 'year' : 'month'}`}
          className="btn pri"
        >
          Continue to payment
        </Link>
      ) : (
        <button type="submit" className="btn pri" disabled={pending || !chosen || paid}>
          {paid
            ? 'Continue to payment'
            : chosen === trial?.id
              ? 'Start my trial'
              : chosen === free?.id
                ? `Start on ${free.name}`
                : 'Choose a plan'}
        </button>
      )}
    </form>
  );
}
