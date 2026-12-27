import { formatMoney, plainMoney, readMoney } from '@cq/billing';
import type { AdminPaymentRow, RefundState } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { isUuid } from '../workspaces/ids';
import { adminRefusal, WORKSPACE_ADMIN_MESSAGES, type AdminResult } from './workspaces';

/*
 * What was paid, for the founders, and giving it back (step 15 section 4.10; F8-17). A person decides on a
 * refund here; the worker asks Razorpay for it seconds later and writes the credit note.
 */

/** The payment provider gives back no less than one rupee, dollar or pound. */
const LEAST_REFUND_MINOR = 100;

export interface AdminRefund {
  readonly id: string;
  readonly amount: string;
  readonly requestedAt: string;
  readonly reason: string;
  /** How far it is: "On its way to the customer". */
  readonly standing: string;
  /** Something for us to do. */
  readonly wrong: boolean;
  readonly creditNote: string | null;
}

export interface AdminPayment {
  readonly id: string;
  readonly workspace: string;
  readonly paidAt: string;
  readonly description: string;
  readonly invoice: string | null;
  /** It paid for nothing: the plan had changed or ended meanwhile. */
  readonly stray: boolean;
  readonly total: string;
  readonly method: string;
  readonly refunds: readonly AdminRefund[];
  /** What can still go back, as the form offers it: "11,798.82". Null when nothing can be asked for now. */
  readonly left: string | null;
  readonly currency: AdminPaymentRow['currency'];
  /** Whether the workspace is on a plan it pays for, which a refund can end. */
  readonly planRuns: boolean;
}

const STANDING: Readonly<Record<RefundState, (error: string) => string>> = {
  requested: (error) => (error ? `Waits for Razorpay: ${error}` : 'Being asked of Razorpay'),
  sent: () => 'On its way to the customer',
  done: () => 'With the customer’s bank',
  refused: (error) => `Razorpay refused: ${error}`,
  returned: () => 'Did not reach the customer, who is still owed it',
};

export function toAdminPayment(row: AdminPaymentRow): AdminPayment {
  const { currency } = row;
  const left = row.total_minor - row.refunded_minor;
  const waits = row.refunds.some(({ state }) => state === 'requested');
  return {
    id: row.id,
    workspace: row.workspace_name ?? 'A deleted workspace',
    paidAt: row.paid_at,
    description: row.description,
    invoice: row.invoice_number,
    stray: !row.applied,
    total: formatMoney(row.total_minor, currency),
    method: row.method_label,
    refunds: row.refunds.map((refund) => ({
      id: refund.id,
      amount: formatMoney(refund.amount_minor, currency),
      requestedAt: refund.requested_at,
      reason: refund.reason,
      standing: STANDING[refund.state](refund.error ?? ''),
      wrong: refund.state === 'refused' || refund.state === 'returned',
      creditNote: refund.credit_note,
    })),
    left: waits || left < LEAST_REFUND_MINOR ? null : plainMoney(left, currency),
    currency,
    planRuns: row.plan_runs,
  };
}

/** The payments of the last 6 months, newest first (at most 500). */
export async function fetchAdminPayments(supabase: AppSupabase): Promise<AdminPayment[]> {
  const { data, error } = await supabase.rpc('admin_payments');
  if (error) throw new Error(`The payments could not be read (${error.code ?? 'error'})`);
  return data.map(toAdminPayment);
}

/** Files a refund for the worker to ask Razorpay for, with or without the end of the plan. */
export async function refundPayment(
  supabase: AppSupabase,
  input: { paymentId: unknown; amount: string; reason: string; endPlan: boolean },
): Promise<AdminResult> {
  if (!isUuid(input.paymentId)) return adminRefusal({ hint: 'payment_unknown' });
  const amount = readMoney(input.amount);
  if (amount === null) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.refundAmount, field: 'amount' };
  const { error } = await supabase.rpc('admin_refund_payment', {
    p_payment_id: input.paymentId.toLowerCase(),
    p_amount_minor: amount,
    p_reason: input.reason,
    p_end_plan: input.endPlan,
  });
  return error ? adminRefusal(error) : { ok: true };
}
