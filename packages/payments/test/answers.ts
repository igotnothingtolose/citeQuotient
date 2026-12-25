/*
 * Answers in the shape of Razorpay's documentation (razorpay.com/docs/api, read on 25 Dec 2026), with
 * made-up ids. Tests hand them to the client in place of the network.
 */

export const subscription = (status: string, extra: object = {}) => ({
  id: 'sub_TestAAAAAAAAAA',
  entity: 'subscription',
  plan_id: 'plan_TestBBBBBBBBBB',
  customer_id: 'cust_TestCCCCCCCCCC',
  status,
  current_start: 1_796_063_400,
  current_end: 1_798_655_400,
  ended_at: null,
  quantity: 1,
  notes: { checkout: 'c1' },
  charge_at: 1_798_655_400,
  start_at: 1_796_063_400,
  end_at: 2_111_423_400,
  auth_attempts: 0,
  total_count: 120,
  paid_count: 1,
  customer_notify: false,
  created_at: 1_796_060_000,
  expire_by: 1_796_067_200,
  short_url: 'https://rzp.io/i/TestDDDD',
  has_scheduled_changes: false,
  change_scheduled_at: null,
  remaining_count: 119,
  ...extra,
});

export const invoice = (paymentId: string | null, extra: object = {}) => ({
  id: `inv_Test${paymentId ?? 'none'}`,
  entity: 'invoice',
  subscription_id: 'sub_TestAAAAAAAAAA',
  payment_id: paymentId,
  status: paymentId ? 'paid' : 'issued',
  amount: 1_179_882,
  amount_paid: paymentId ? 1_179_882 : 0,
  amount_due: paymentId ? 0 : 1_179_882,
  currency: 'INR',
  paid_at: paymentId ? 1_796_063_500 : null,
  billing_start: 1_796_063_400,
  billing_end: 1_798_655_400,
  ...extra,
});

export const link = (status: string, extra: object = {}) => ({
  accept_partial: false,
  amount: 2_949_882,
  amount_paid: status === 'paid' ? 2_949_882 : 0,
  cancelled_at: 0,
  created_at: 1_796_060_000,
  currency: 'INR',
  description: 'Agency Growth, 21 Dec 2026 – 20 Jan 2027',
  expire_by: 1_799_000_000,
  id: 'plink_TestEEEEEEEEEE',
  notes: { checkout: 'c2' },
  payments:
    status === 'paid'
      ? [
          {
            amount: 2_949_882,
            created_at: 1_796_070_000,
            method: 'netbanking',
            payment_id: 'pay_TestLinkAAAAAA',
            status: 'captured',
          },
        ]
      : null,
  reference_id: 'c2',
  reminder_enable: false,
  short_url: 'https://rzp.io/l/TestFFFF',
  status,
  ...extra,
});

export const payment = (extra: object = {}) => ({
  id: 'pay_TestGGGGGGGGGG',
  entity: 'payment',
  amount: 1_179_882,
  currency: 'INR',
  status: 'captured',
  order_id: 'order_TestHHHHHHHHH',
  invoice_id: 'inv_TestIIIIIIIIII',
  international: false,
  method: 'card',
  amount_refunded: 0,
  refund_status: null,
  captured: true,
  description: 'Agency Starter, a month',
  card: { last4: '4366', network: 'Visa', type: 'credit', international: false, name: 'P Shah' },
  bank: null,
  wallet: null,
  vpa: null,
  email: 'someone@example.com',
  contact: '+919000000000',
  notes: [],
  fee: 41_628,
  tax: 6_350,
  created_at: 1_796_063_500,
  ...extra,
});

export const refund = (status: string, extra: object = {}) => ({
  id: 'rfnd_TestJJJJJJJJJJ',
  entity: 'refund',
  amount: 1_179_882,
  currency: 'INR',
  payment_id: 'pay_TestGGGGGGGGGG',
  receipt: 'refund-reference-1',
  status,
  created_at: 1_796_160_000,
  speed_requested: 'normal',
  ...extra,
});

export const refusal = (description: string, extra: object = {}) => ({
  error: {
    code: 'BAD_REQUEST_ERROR',
    description,
    source: 'business',
    step: 'payment_initiation',
    reason: 'input_validation_failed',
    metadata: {},
    ...extra,
  },
});
