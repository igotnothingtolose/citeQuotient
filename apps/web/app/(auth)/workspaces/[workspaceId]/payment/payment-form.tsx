'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { startPaymentAction } from '../../../../(app)/actions';
import { NOTHING_YET, sendForm } from '../../../../(app)/shell/form-dialog';
import { DetailsFields, type DetailsFormProps } from '../../../../(app)/w/[workspaceId]/billing/details-form';
import {
  ChoiceFields,
  usePlanChoice,
  WhatItDoes,
} from '../../../../(app)/w/[workspaceId]/billing/plan-picker';
import type { PlanChoices } from '../../../../../lib/billing/choices';
import { Banner } from '../../../ui';

/** What the chosen plan costs today, whom the invoice is for, and the button that asks for Razorpay's page. */
export function PaymentForm({
  plan,
  annual,
  back,
  details,
}: {
  plan: PlanChoices;
  annual: boolean;
  /** Where the plans are. */
  back: string;
  details: DetailsFormProps;
}) {
  const [state, send, pending] = useActionState(startPaymentAction, NOTHING_YET);
  // By the month is no answer yet to how a dear plan is paid, so a year at once is offered first (F8-12).
  const picking = usePlanChoice([plan], { planId: plan.planId, interval: annual ? 'year' : null });
  const { choice } = picking;
  if (!choice) return null;
  return (
    <form onSubmit={sendForm(send)} className="stack">
      <ChoiceFields workspaceId={details.workspaceId} choice={choice} />
      <div>
        <b>{plan.name}</b> · {choice.price}
        {choice.per}
        {choice.founding ? <span className="tag acc long mt8">{choice.founding}</span> : null}
        <WhatItDoes picking={picking} />
      </div>
      <div>
        <DetailsFields {...details} />
      </div>
      {state.error ? <Banner tone="bad">{state.error}</Banner> : null}
      <div className="row">
        <Link href={back} className="btn">
          Back
        </Link>
        <button type="submit" className="btn pri" disabled={pending || choice.does === 'nothing'}>
          {pending ? 'One moment…' : 'Continue to Razorpay'}
        </button>
      </div>
      <p className="small muted">
        Razorpay’s page opens next. Your {details.india ? 'card or UPI details' : 'card details'} go straight
        to it and never pass through us.
      </p>
    </form>
  );
}
