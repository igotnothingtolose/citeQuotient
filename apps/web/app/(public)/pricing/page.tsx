import type { Metadata } from 'next';
import Link from 'next/link';
import { createClient } from '../../../lib/supabase/server';
import { fetchPlans, planPrice, publicPlans, trialPlan, type Currency } from '../../../lib/workspaces/plans';
import { first } from '../../(auth)/params';

export const metadata: Metadata = { title: 'Pricing' };

const CURRENCIES: readonly Currency[] = ['INR', 'USD'];

/**
 * Pricing, rendered from the plans table (step 07 section 4.3, F8-20): change a row and this page
 * changes, with no release. Prices are monthly and before tax; annual prices and founding offers
 * come with billing (step 15). Anyone may read it: Google's consent screen and Razorpay's
 * activation look for it (step 03).
 */
export default async function PricingPage(props: PageProps<'/pricing'>) {
  const params = await props.searchParams;
  const currency: Currency = first(params.currency)?.toUpperCase() === 'USD' ? 'USD' : 'INR';
  const plans = await fetchPlans(await createClient());
  const listed = publicPlans(plans);
  const trial = trialPlan(plans);
  return (
    <article className="stack">
      <div>
        <h1>Pricing</h1>
        <p className="muted mt8">
          Plans for agencies and for brands, tracked on ChatGPT, Gemini, Google AI Overviews and Google AI
          Mode.
        </p>
      </div>
      {trial ? (
        <div className="callout row between">
          <span>
            <b>{trial.name}.</b> {trial.blurb}
          </span>
          <Link href="/sign-up" className="btn pri sm">
            Start your trial
          </Link>
        </div>
      ) : null}
      <div className="row between">
        <nav className="seg" aria-label="Currency">
          {CURRENCIES.map((code) => (
            <Link
              key={code}
              href={code === 'INR' ? '/pricing' : `/pricing?currency=${code}`}
              aria-current={currency === code ? 'true' : undefined}
              scroll={false}
            >
              {code}
            </Link>
          ))}
        </nav>
        <span className="small muted">Monthly prices, before tax</span>
      </div>
      <div className="grid g2">
        {listed.map((plan) => {
          const price = planPrice(plan, currency);
          return (
            <section key={plan.id} className="plancard" style={{ cursor: 'default' }} aria-label={plan.name}>
              <b>{plan.name}</b>
              <span className="pr">
                {price.amount}
                <small>{price.per}</small>
              </span>
              <span className="small muted">{plan.blurb}</span>
              <ul>
                {plan.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
              {price.tax ? <span className="small muted">{price.tax}</span> : null}
              {plan.kind === 'custom' ? (
                <Link href="/contact" className="small">
                  Talk to us
                </Link>
              ) : null}
            </section>
          );
        })}
      </div>
      <p className="small muted">
        Prices in rupees are before GST at 18%. Prices in dollars are for customers outside India and carry no
        GST. Limits are per workspace; reaching one stops new projects, prompts or audits, never the tracking
        that already runs.
      </p>
    </article>
  );
}
