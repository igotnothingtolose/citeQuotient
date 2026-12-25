'use client';

import type { Interval } from '@cq/billing';
import { useId, useState } from 'react';
import type { Choice, PlanChoices } from '../../../../../lib/billing/choices';
import type { Words } from '../../../../../lib/billing/words';

export interface Picked {
  readonly planId: string | null;
  readonly interval: Interval | null;
}

/** Which plan is picked, and whether by the month or by the year. */
export function usePlanChoice(plans: readonly PlanChoices[], start: Picked) {
  const [planId, setPlanId] = useState(start.planId ?? plans[0]?.planId ?? '');
  const [annual, setAnnual] = useState(start.interval === 'year');
  // Where a month is above what may be debited by itself, a year paid at once is offered first (F8-12);
  // somebody who already pays each month by a link starts from that.
  const [monthlyByLink, setMonthlyByLink] = useState(
    start.interval === 'month' &&
      Boolean(plans.find((candidate) => candidate.planId === start.planId)?.byLink),
  );
  const plan = plans.find((candidate) => candidate.planId === planId) ?? null;
  const asksHow = !annual && plan?.byLink ? plan.byLink : null;
  const wanted: Interval = annual || (asksHow && !monthlyByLink) ? 'year' : 'month';
  const choice: Choice | null = plan?.[wanted] ?? plan?.month ?? plan?.year ?? null;
  return { plans, planId, setPlanId, annual, setAnnual, monthlyByLink, setMonthlyByLink, asksHow, choice };
}

export type Picking = ReturnType<typeof usePlanChoice>;

/**
 * The prototype's plan cards, by the month or by the year, and below them what the picked one does: the
 * sum that is due today or the day a change takes effect (step 15 sections 4.5 to 4.7).
 */
export function PlanPicker({ picking }: { picking: Picking }) {
  const { plans, planId, setPlanId, annual, setAnnual } = picking;
  const id = useId();
  return (
    <>
      <div className="row between mb16">
        <div className="seg" role="group" aria-label="Pay by">
          <button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)}>
            Monthly
          </button>
          <button type="button" aria-pressed={annual} onClick={() => setAnnual(true)}>
            Annual · 2 months free
          </button>
        </div>
      </div>
      <fieldset
        className={`grid ${plans.length > 2 ? 'g4' : 'g2'}`}
        style={{ border: 0, padding: 0, margin: 0 }}
      >
        <legend className="sr">Plans</legend>
        {plans.map((plan) => {
          const shown = (annual ? plan.year : plan.month) ?? plan.month ?? plan.year;
          return shown ? (
            <label key={plan.planId} className="plancard">
              <input
                type="radio"
                name={`${id}plan`}
                value={plan.planId}
                className="sr"
                checked={planId === plan.planId}
                onChange={() => setPlanId(plan.planId)}
              />
              <b>{plan.name}</b>
              <span className="pr">
                {shown.price}
                <small>{shown.per}</small>
              </span>
              {shown.founding ? <span className="tag acc long">{shown.founding}</span> : null}
              <span className="small muted">{plan.blurb}</span>
              <ul>
                {plan.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
              {shown.tax ? <span className="small muted">{shown.tax}</span> : null}
            </label>
          ) : null;
        })}
      </fieldset>
      <WhatItDoes picking={picking} />
    </>
  );
}

/** What the picked plan costs or changes, and for one that is too dear to be debited by itself, how to pay. */
export function WhatItDoes({ picking }: { picking: Picking }) {
  const { monthlyByLink, setMonthlyByLink, asksHow, choice } = picking;
  const id = useId();
  if (!choice?.title) return null;
  return (
    <div className="callout mt16" aria-live="polite">
      <b>{choice.title}</b>
      {choice.text.length > 0 ? (
        <p className="small mt8">
          <Sentence words={choice.text} />
        </p>
      ) : null}
      {asksHow ? (
        <>
          <p className="small mt8" id={`${id}how`}>
            <b>How to pay for it:</b>
          </p>
          <div role="radiogroup" aria-labelledby={`${id}how`}>
            <label className="check">
              <input
                type="radio"
                name={`${id}how`}
                checked={!monthlyByLink}
                onChange={() => setMonthlyByLink(false)}
              />
              <span>
                <b>Annual prepay</b> · {asksHow.annual}
              </span>
            </label>
            <label className="check">
              <input
                type="radio"
                name={`${id}how`}
                checked={monthlyByLink}
                onChange={() => setMonthlyByLink(true)}
              />
              <span>
                <b>Monthly invoice with a payment link</b> · {asksHow.monthly}
              </span>
            </label>
          </div>
          <p className="small muted">{asksHow.why}</p>
        </>
      ) : null}
      {choice.after ? <p className="small muted mt8">{choice.after}</p> : null}
    </div>
  );
}

export const Sentence = ({ words }: { words: Words }) =>
  words.map((part, index) => (typeof part === 'string' ? part : <b key={index}>{part.b}</b>));

/** What a form sends of the choice; the database and the worker decide the rest. */
export const ChoiceFields = ({ workspaceId, choice }: { workspaceId: string; choice: Choice }) => (
  <>
    <input type="hidden" name="workspaceId" value={workspaceId} />
    <input type="hidden" name="does" value={choice.does} />
    <input type="hidden" name="kind" value={choice.kind ?? ''} />
    <input type="hidden" name="planId" value={choice.planId} />
    <input type="hidden" name="interval" value={choice.interval} />
  </>
);
