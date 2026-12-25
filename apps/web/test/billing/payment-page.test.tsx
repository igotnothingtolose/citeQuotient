import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingOfferRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { PLANS } from '../workspaces/plan-rows';
import { checkoutRow, DAY_18, detailsRow, offerRow, PRICES, W } from './rows';

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../app/(app)/actions', () => ({ startPaymentAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const { default: PaymentPage } = await import('../../app/(auth)/workspaces/[workspaceId]/payment/page');

const open = async (query: Record<string, string> = { plan: 'starter', by: 'month' }) =>
  renderToStaticMarkup(
    await PaymentPage({ params: Promise.resolve({ workspaceId: W }), searchParams: Promise.resolve(query) }),
  );

let db: FakeDb;

function signedIn(over: Partial<WorkspaceSummary> = {}) {
  const workspace: WorkspaceSummary = {
    id: W,
    type: 'agency',
    name: 'Northlight Digital',
    status: 'active',
    billingCountry: 'IN',
    planId: null,
    deletionScheduledFor: null,
    createdAt: '2026-12-08T05:50:00Z',
    role: 'owner',
    ...over,
  };
  access.requireWorkspace.mockResolvedValue({
    user: { id: 'u1', email: 'priya@northlight.example', name: 'Priya Shah' },
    workspace,
    workspaces: [workspace],
  });
}

const offered = (over: Partial<BillingOfferRow>) =>
  db.onRpc('billing_offer', { data: [offerRow(over)], error: null });
const field = (name: string, value: string) => `<input type="hidden" name="${name}" value="${value}"/>`;

afterEach(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: DAY_18, toFake: ['Date'] });
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  db.on('plans', 'select', { data: PLANS, error: null });
  db.on('plan_prices', 'select', { data: PRICES, error: null });
  offered({});
  signedIn();
});

describe("sign-up's payment (F8-09, F8-10)", () => {
  it('says what is due today with GST, and asks whom the invoice is for', async () => {
    offered({ founding: true, founding_left: 16 });
    const html = await open();
    expect(html).toContain('<h1 class="auth-title">Payment</h1>');
    expect(html).toContain('UPI AutoPay, cards or e-mandates. Add a GSTIN for a GST invoice.');
    // Section 5: ₹5,999 + 18% GST = ₹7,078.82.
    expect(html).toContain('₹7,078.82');
    expect(html).toContain('Founding price ₹5,999 for 24 months · 16 of 25 places left');
    expect(html).toContain(field('does', 'pay') + field('kind', 'subscribe') + field('planId', 'starter'));
    expect(html).toContain(field('interval', 'month'));
    expect(html).toContain('name="legalName" value="Northlight Digital"');
    expect(html).toContain('name="gstin"');
    expect(html).toContain('Continue to Razorpay');
    // The Plan step comes back with the same choice.
    expect(html).toContain(`href="/workspaces/${W}/plan?plan=starter&amp;by=month"`);
    // The steps of sign-up: the plan is chosen.
    expect(html).toContain('<span class="done"><i>✓</i>Plan</span><span><i>4</i>First audit</span>');
  });

  it('starts from the billing details that are stored', async () => {
    db.on('billing_details', 'select', { data: [detailsRow()], error: null });
    const html = await open();
    expect(html).toContain('name="legalName" value="Northlight Digital LLP"');
    expect(html).toContain('<option value="27" selected="">Maharashtra</option>');
  });

  it('offers a year first where a month is above what may be debited by itself (F8-12)', async () => {
    const html = await open({ plan: 'growth', by: 'month' });
    expect(html).toContain('How to pay for it:');
    expect(html).toContain('<b>Annual prepay</b>');
    expect(html).toContain('<b>Monthly invoice with a payment link</b>');
    expect(html).toContain(field('interval', 'year'));
    expect(html.match(/type="radio"[^>]*checked=""/g)).toHaveLength(1);
  });

  it('takes a card from abroad, without GST', async () => {
    signedIn({ billingCountry: 'GB', name: 'Kettle & Key' });
    offered({ currency: 'USD' });
    const html = await open({ plan: 'starter', by: 'month' });
    expect(html).toContain('a debit or credit card. Your invoice carries no GST, as an export.');
    expect(html).toContain('$119');
    expect(html).not.toContain('name="gstin"');
    expect(html).not.toContain('UPI');
    expect(html).not.toContain('₹');
  });

  it('shows the way to Razorpay’s page once it is open, and no second form', async () => {
    db.on('checkouts', 'select', { data: [checkoutRow()], error: null });
    const html = await open({});
    expect(html).toContain('Razorpay’s page is ready.');
    expect(html).toContain('href="https://rzp.example/i/abc"');
    expect(html).toContain('Choose another plan');
    expect(html).not.toContain('<form');
  });

  it('says what went wrong at Razorpay above the form', async () => {
    const failed = checkoutRow({
      state: 'failed',
      problem: 'provider',
      settled_at: '2026-12-08T05:59:30.000Z',
    });
    db.on('checkouts', 'select', { data: [failed], error: null });
    const html = await open();
    expect(html).toContain('The payment page was not opened. Nothing was charged.');
    expect(html).toContain('<form');
  });

  it('says that the payment arrived, and leads to the first project', async () => {
    signedIn({ planId: 'starter' });
    const done = checkoutRow({ state: 'done', settled_at: '2026-12-08T05:59:50.000Z' });
    db.on('checkouts', 'select', { data: [done], error: null });
    const html = await open();
    expect(html).toContain('You’re on Agency Starter.');
    expect(html).toContain(`href="/w/${W}/projects/new"`);
    expect(html).not.toContain('<form');
  });

  it('is for the Owner of a workspace without a plan, once payment is open', async () => {
    signedIn({ planId: 'starter' });
    await expect(open()).rejects.toThrow(`redirect:/w/${W}/projects/new`);
    signedIn({ role: 'admin' });
    await expect(open()).rejects.toThrow(`redirect:/w/${W}`);
    signedIn({ status: 'deletion_scheduled' });
    await expect(open()).rejects.toThrow(`redirect:/w/${W}`);
    signedIn();
    for (const plan of ['scale', 'trial', 'brand', 'nonsense'])
      await expect(open({ plan }), plan).rejects.toThrow(`redirect:/workspaces/${W}/plan`);
    offered({ payments_open: false });
    await expect(open()).rejects.toThrow(`redirect:/workspaces/${W}/plan?plan=starter&by=month`);
  });
});
