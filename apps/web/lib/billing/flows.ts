import {
  CHECKOUT_KINDS,
  checkGstin,
  dayOf,
  gstinProblem,
  INTERVALS,
  isGstState,
  longDay,
  stateName,
  type CheckoutKind,
  type Interval,
} from '@cq/billing';
import type { AppSupabase } from '../supabase/server';
import { messageForHint, WORKSPACE_MESSAGES } from '../workspaces/messages';
import { CANCEL_REASONS } from './reasons';

/**
 * What the Owner does on the billing page (step 15; F8-09, F8-11 to F8-13). Each is a function of the
 * database, which checks who asks and whether it can be done now; nothing here charges anybody.
 */

export type Done = { readonly ok: true; readonly notice: string };
export type Refused = { readonly ok: false; readonly error: string };
export type Outcome = Done | Refused;

const refused = (error: string): Refused => ({ ok: false, error });

const isOneOf = <T extends string>(all: readonly T[], value: string): value is T =>
  (all as readonly string[]).includes(value);

export interface Bought {
  readonly kind: string;
  readonly planId: string;
  readonly interval: string;
}

/** Asks for a payment page; the worker opens it, and the billing page shows the way to it. */
export async function askForPage(
  supabase: AppSupabase,
  workspaceId: string,
  { kind, planId, interval }: Bought,
): Promise<Outcome> {
  if (!isOneOf<CheckoutKind>(CHECKOUT_KINDS, kind)) return refused(WORKSPACE_MESSAGES.unavailable);
  const chooses = kind === 'subscribe' || kind === 'upgrade';
  if (chooses && !isOneOf<Interval>(INTERVALS, interval)) return refused(WORKSPACE_MESSAGES.planUnavailable);
  const { error } = await supabase.rpc('request_checkout', {
    p_workspace_id: workspaceId,
    p_kind: kind,
    p_plan_id: chooses ? planId : null,
    p_interval: chooses ? (interval as Interval) : null,
  });
  return error ? refused(messageForHint(error.hint)) : { ok: true, notice: 'Opening Razorpay’s page…' };
}

/** A smaller plan, or months in place of a year, from the renewal; or the plan as it is after all. */
export async function changeAtRenewal(
  supabase: AppSupabase,
  workspaceId: string,
  { planId, interval }: Omit<Bought, 'kind'>,
): Promise<Outcome> {
  if (!isOneOf<Interval>(INTERVALS, interval)) return refused(WORKSPACE_MESSAGES.planUnavailable);
  const { error } = await supabase.rpc('change_plan_at_renewal', {
    p_workspace_id: workspaceId,
    p_plan_id: planId,
    p_interval: interval,
  });
  if (error) return refused(messageForHint(error.hint));
  const [{ data: sub }, { data: plan }] = await Promise.all([
    supabase
      .from('subscriptions')
      .select('period_end, next_plan_id')
      .eq('workspace_id', workspaceId)
      .maybeSingle(),
    supabase.from('plans').select('name').eq('id', planId).maybeSingle(),
  ]);
  const name = plan?.name ?? 'the plan you chose';
  if (!sub?.next_plan_id || !sub.period_end) return { ok: true, notice: `You stay on ${name}.` };
  return { ok: true, notice: `Switching to ${name} on ${longDay(dayOf(new Date(sub.period_end)))}.` };
}

export async function cancelPlan(
  supabase: AppSupabase,
  workspaceId: string,
  reason: string,
): Promise<Outcome> {
  const { error } = await supabase.rpc('cancel_subscription', {
    p_workspace_id: workspaceId,
    p_reason: isOneOf(CANCEL_REASONS, reason) ? reason : null,
  });
  return error ? refused(messageForHint(error.hint)) : { ok: true, notice: 'Cancelled.' };
}

export async function keepPlan(supabase: AppSupabase, workspaceId: string): Promise<Outcome> {
  const { error } = await supabase.rpc('keep_subscription', { p_workspace_id: workspaceId });
  return error
    ? refused(messageForHint(error.hint))
    : { ok: true, notice: 'Your plan continues. Nothing else changes.' };
}

/** A copy of the workspace's data; the worker makes it, and the billing page has the download (F8-13). */
export async function askForExport(supabase: AppSupabase, workspaceId: string): Promise<Outcome> {
  const { error } = await supabase.rpc('request_data_export', { p_workspace_id: workspaceId });
  return error
    ? refused(messageForHint(error.hint))
    : { ok: true, notice: 'Preparing a copy of your data. It is on this page when it is ready.' };
}

export interface TypedDetails {
  readonly legalName: string;
  readonly address: string;
  readonly state: string;
  readonly gstin: string;
}

/** Who the invoices are made out to. A GSTIN that cannot be right is refused with what is wrong with it. */
export async function saveDetails(
  supabase: AppSupabase,
  workspace: { readonly id: string; readonly billingCountry: string },
  typed: TypedDetails,
): Promise<Outcome> {
  const india = workspace.billingCountry === 'IN';
  const legalName = typed.legalName.replace(/\s+/g, ' ').trim();
  const address = typed.address.trim();
  if (!legalName || !address) return refused('The legal name and the address are needed for the invoice.');
  let gstin: string | null = null;
  if (india) {
    if (!isGstState(typed.state)) return refused(WORKSPACE_MESSAGES.billingState);
    if (typed.gstin.trim()) {
      const check = checkGstin(typed.gstin);
      if (!check.ok) return refused(`${gstinProblem(check.reason)} Fix it, or leave the GSTIN empty.`);
      if (check.stateCode !== typed.state)
        return refused(
          `This GSTIN is registered in ${stateName(check.stateCode)}. Choose that state, or enter the GSTIN of your registration in ${stateName(typed.state)}.`,
        );
      gstin = check.gstin;
    }
  }
  const { error } = await supabase.rpc('save_billing_details', {
    p_workspace_id: workspace.id,
    p_legal_name: legalName,
    p_address: address,
    p_state: india ? typed.state : null,
    p_gstin: gstin,
  });
  return error
    ? refused(messageForHint(error.hint))
    : { ok: true, notice: 'Billing details saved. The next invoice uses them.' };
}

/** Sign-up's payment: whom the invoice is made out to first, then the payment page for the plan. */
export async function startPayment(
  supabase: AppSupabase,
  workspace: { readonly id: string; readonly billingCountry: string },
  typed: TypedDetails,
  bought: Bought,
): Promise<Outcome> {
  const saved = await saveDetails(supabase, workspace, typed);
  return saved.ok ? askForPage(supabase, workspace.id, bought) : saved;
}
