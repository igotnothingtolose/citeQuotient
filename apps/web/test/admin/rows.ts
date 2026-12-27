import type { AdminBillingAccountRow, AdminPaymentRow, SellerDetailsRow } from '../../lib/supabase/database';

/** Rows of the founders' functions for the unit tests (step 15). */

export const PAYMENT_ID = '0a1b2c3d-0000-4000-8000-000000000001';

/** Northlight's first month of Agency Starter, with its tax. */
export const adminPaymentRow = (over: Partial<AdminPaymentRow> = {}): AdminPaymentRow => ({
  id: PAYMENT_ID,
  workspace_id: '6f1c2a3b-0000-4000-8000-000000000001',
  workspace_name: 'Northlight Digital',
  paid_at: '2026-11-21T06:00:00Z',
  description: 'Agency Starter, 21 Nov – 20 Dec 2026',
  applied: true,
  currency: 'INR',
  total_minor: 1_179_882,
  refunded_minor: 0,
  method_label: 'Visa card ending 4366',
  invoice_number: 'INV/2026-27/0142',
  plan_runs: true,
  refunds: [],
  ...over,
});

export const refundRow = (
  over: Partial<AdminPaymentRow['refunds'][number]> = {},
): AdminPaymentRow['refunds'][number] => ({
  id: '3e4f5a6b-0000-4000-8000-000000000001',
  amount_minor: 500_000,
  reason: 'Tracking was down for two days',
  state: 'requested',
  ends_plan: false,
  requested_at: '2026-12-04T10:00:00Z',
  error: null,
  credit_note: null,
  ...over,
});

export const WORKSPACE_ID = '6f1c2a3b-0000-4000-8000-000000000001';

/** An agency in India on a trial, which has entered its GSTIN. */
export const accountRow = (over: Partial<AdminBillingAccountRow> = {}): AdminBillingAccountRow => ({
  workspace_id: WORKSPACE_ID,
  workspace_name: 'Northlight Digital',
  billing_country: 'IN',
  legal_name: 'Northlight Digital LLP',
  gstin: '27AAKFN4821M1ZV',
  gstin_status: 'unchecked',
  currency: 'INR',
  usual_currency: 'INR',
  priced: false,
  ...over,
});

export const SELLER: SellerDetailsRow = {
  legal_name: 'Example Software Private Limited',
  address: '1 Example Road\nLucknow 226001',
  state: '09',
  gstin: '09AAMCA7316R1ZW',
  sac: '998314',
  email: 'billing@example.com',
};
