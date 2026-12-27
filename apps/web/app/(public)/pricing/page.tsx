import { FOUNDING_MONTHS, FOUNDING_NOTICE_DAYS, priceOf, type Interval } from '@cq/billing';
import type { Metadata } from 'next';
import Link from 'next/link';
import { foundingOffer } from '../../../lib/billing/choices';
import { createClient } from '../../../lib/supabase/server';
import { fetchPlans, planPrice, publicPlans, trialPlan, type Currency } from '../../../lib/workspaces/plans';
import { first } from '../../(auth)/params';

export const metadata: Metadata = { title: 'Pricing' };

const CURRENCIES: readonly Currency[] = ['INR', 'USD'];
const INTERVALS: readonly (readonly [Interval, string])[] = [
  ['month', 'Monthly'],
  ['year', 'Annual · 2 months free'],
];

/** The page in one currency, by the month or by the year. */
function pricingHref(currency: Currency, interval: Interval): string {
  const query = new URLSearchParams();
  if (currency !== 'INR') query.set('currency', currency);
  if (interval === 'year') query.set('by', 'year');
  return query.size > 0 ? `/pricing?${query}` : '/pricing';
}

/**
 * Pricing, rendered from the plans and their prices in the database (step 07 section 4.3, F8-20; step 15
 * section 4.5, F8-11): change a row and this page changes, with no release. The founding price is shown
 * while some of its 25 places are left. Anyone may read it: Google's consent screen and Razorpay's
 * activation look for it (step 03).
 */
export default async function PricingPage(props: PageProps<'/pricing'>) {
  const params = await props.searchParams;
  const currency: Currency = first(params.currency)?.toUpperCase() === 'USD' ? 'USD' : 'INR';
  const interval: Interval = first(params.by) === 'year' ? 'year' : 'month';
  const supabase = await createClient();
  const [plans, { data: prices, error }, { data: left, error: noPlaces }] = await Promise.all([
    fetchPlans(supabase),
    supabase.from('plan_prices').select('plan_id, currency, interval, founding, amount_minor'),
    supabase.rpc('founding_places_left'),
  ]);
  if (error ?? noPlaces) throw new Error(`Could not read the prices: ${(error ?? noPlaces)!.message}`);
  const listed = publicPlans(plans);
  const trial = trialPlan(plans);
  const founding = (planId: string): string | null => {
    const minor = priceOf(prices ?? [], { plan_id: planId, currency, interval, founding: true });
    return minor === null || !left ? null : foundingOffer(minor, interval, currency, left);
  };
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
              href={pricingHref(code, interval)}
              aria-current={currency === code ? 'true' : undefined}
              scroll={false}
            >
              {code}
            </Link>
          ))}
        </nav>
        <nav className="seg" aria-label="Pay by">
          {INTERVALS.map(([by, label]) => (
            <Link
              key={by}
              href={pricingHref(currency, by)}
              aria-current={interval === by ? 'true' : undefined}
              scroll={false}
            >
              {label}
            </Link>
          ))}
        </nav>
      </div>
      <div className="grid g2">
        {listed.map((plan) => {
          const price = planPrice(plan, currency, interval, prices ?? []);
          const offer = founding(plan.id);
          return (
            <section key={plan.id} className="plancard" style={{ cursor: 'default' }} aria-label={plan.name}>
              <b>{plan.name}</b>
              <span className="pr">
                {price.amount}
                <small>{price.per}</small>
              </span>
              {offer ? <span className="tag acc long">{offer}</span> : null}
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
        {left
          ? ` The founding price is kept for ${FOUNDING_MONTHS} months from an agency’s first payment, and we write to it ${FOUNDING_NOTICE_DAYS} days before the list price applies.`
          : null}
      </p>
    </article>
  );
}
