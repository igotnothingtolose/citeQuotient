import type { TaxPlace } from '@cq/billing';
import type {
  BillingDetailsRow,
  BillingOfferRow,
  CheckoutRow,
  PlanPriceRow,
  SubscriptionRow,
} from '../supabase/database';
import type { AppSupabase } from '../supabase/server';

/**
 * What the billing page reads (step 15), with the Owner's own session: row-level security gives nobody
 * else a row of it (SP-05, FD-15).
 */

/** How many payment pages back the page looks for the ones that matter. */
const RECENT = 10;

const SUBSCRIPTION = `workspace_id, plan_id, status, currency, interval, price_minor, founding, founding_until,
  started_at, period_start, period_end, paid_until, collection, method_label, cancel_at_period_end, cancel_reason,
  next_plan_id, next_interval, next_founding, next_price_minor, past_due_since, paused_at, closes_at, updated_at`;
const CHECKOUT = `id, workspace_id, kind, plan_id, interval, founding, currency, requested_at, state, problem,
  price_minor, collection, net_minor, tax_minor, total_minor, renews_minor, period_start, period_end, description,
  url, expires_at, opened_at, settled_at`;

export interface Billing {
  /** Null before a plan. */
  readonly subscription: SubscriptionRow | null;
  readonly offer: BillingOfferRow;
  readonly details: BillingDetailsRow | null;
  readonly prices: readonly PlanPriceRow[];
  /** The latest payment pages, newest first. */
  readonly checkouts: readonly CheckoutRow[];
}

export async function fetchBilling(supabase: AppSupabase, workspaceId: string): Promise<Billing> {
  const [subscription, offer, details, prices, checkouts] = await Promise.all([
    supabase.from('subscriptions').select(SUBSCRIPTION).eq('workspace_id', workspaceId).maybeSingle(),
    supabase.rpc('billing_offer', { p_workspace_id: workspaceId }),
    supabase
      .from('billing_details')
      .select('workspace_id, legal_name, address, state, gstin, gstin_status, updated_at')
      .eq('workspace_id', workspaceId)
      .maybeSingle(),
    supabase.from('plan_prices').select('plan_id, currency, interval, founding, amount_minor'),
    supabase
      .from('checkouts')
      .select(CHECKOUT)
      .eq('workspace_id', workspaceId)
      .order('requested_at', { ascending: false })
      .limit(RECENT),
  ]);
  const error = subscription.error ?? offer.error ?? details.error ?? prices.error ?? checkouts.error;
  const [offered] = offer.data ?? [];
  if (error || !offered)
    throw new Error(`Could not read the workspace's billing: ${error?.message ?? 'no row'}`);
  return {
    subscription: subscription.data,
    offer: offered,
    details: details.data,
    prices: prices.data ?? [],
    checkouts: checkouts.data ?? [],
  };
}

/**
 * Where a workspace is taxed. Until its state is known an Indian one counts as in another state than ours;
 * GST comes to 18% either way, and nothing can be paid before the billing details are in.
 */
export const placeOf = (
  country: string,
  { offer, details }: Pick<Billing, 'offer' | 'details'>,
): TaxPlace => ({
  sellerState: offer.seller_state ?? 'ours',
  country,
  state: country === 'IN' ? (details?.state ?? 'theirs') : null,
});
