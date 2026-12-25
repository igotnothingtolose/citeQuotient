import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingOfferRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { checkoutRow, offerRow, PRICES } from '../billing/rows';
import { fakeDb, type FakeDb } from './fake-db';
import { PLANS } from './plan-rows';

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../app/(app)/actions', () => ({ choosePlanAction: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const { default: ChoosePlanPage } = await import('../../app/(auth)/workspaces/[workspaceId]/plan/page');
const { default: PricingPage } = await import('../../app/(public)/pricing/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const choosing = (query: Record<string, string> = {}) => ({
  params: Promise.resolve({ workspaceId: W }),
  searchParams: Promise.resolve(query),
});
const params = choosing();

function workspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    id: W,
    type: 'agency',
    name: 'Northlight Digital',
    status: 'active',
    billingCountry: 'IN',
    planId: null,
    deletionScheduledFor: null,
    createdAt: '2026-12-01T00:00:00Z',
    role: 'owner',
    ...overrides,
  };
}

let db: FakeDb;

function signedIn(summary: WorkspaceSummary, others: WorkspaceSummary[] = []) {
  access.requireWorkspace.mockResolvedValue({
    user: { id: 'u1', email: 'priya@northlight.example', name: 'Priya Shah' },
    workspace: summary,
    workspaces: [summary, ...others],
  });
}

const offered = (over: Partial<BillingOfferRow>) =>
  db.onRpc('billing_offer', { data: [offerRow(over)], error: null });

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  db.on('plans', 'select', { data: PLANS, error: null });
  db.on('plan_prices', 'select', { data: PRICES, error: null });
  offered({ payments_open: false });
});

describe("sign-up's Plan step (step 07 section 4.1)", () => {
  it('offers the Owner the trial first, then the plans for the workspace, in its currency', async () => {
    signedIn(workspace());
    const html = renderToStaticMarkup(await ChoosePlanPage(params));
    expect(html).toContain('Start with a trial, or pick a plan');
    expect(html).toContain('14-day trial');
    expect(html).toContain('It starts with an audit of a domain you choose.');
    expect(html).toContain('or pay now');
    expect(html).toContain('Agency Starter');
    expect(html).toContain('₹9,999');
    expect(html).toContain('+ 18% GST');
    expect(html).toContain('Agency Growth');
    expect(html).not.toContain('Agency Scale');
    expect(html).toContain('Start my trial');
    // The sign-up steps, with the Plan step current, for someone's first workspace.
    expect(html).toMatch(
      /<span class="on" aria-current="step"><i>3<\/i>Plan<\/span><span><i>4<\/i>First audit<\/span>/,
    );
  });

  it('leads from a paid plan to its payment, by the month or by the year (F8-09, F8-11)', async () => {
    signedIn(workspace());
    offered({ founding: true, founding_left: 16 });
    const html = renderToStaticMarkup(await ChoosePlanPage(choosing({ plan: 'starter', by: 'month' })));
    expect(html).toContain('₹9,999<small> a month</small>');
    expect(html).toContain('Founding price ₹5,999 for 24 months · 16 of 25 places left');
    expect(html).toContain(`href="/workspaces/${W}/payment?plan=starter&amp;by=month"`);
    expect(html).not.toContain('not open yet');
    const byYear = renderToStaticMarkup(await ChoosePlanPage(choosing({ plan: 'growth', by: 'year' })));
    expect(byYear).toContain('₹2,49,990<small> a year</small>');
    expect(byYear).toContain('Founding price ₹1,49,990 a year for 24 months');
    expect(byYear).toContain(`href="/workspaces/${W}/payment?plan=growth&amp;by=year"`);
  });

  it('says that payment is not open yet, and offers the trial meanwhile', async () => {
    signedIn(workspace());
    const html = renderToStaticMarkup(await ChoosePlanPage(choosing({ plan: 'starter' })));
    expect(html).toContain('Paid plans start with payment, which is not open yet.');
    expect(html).toContain('disabled="">Continue to payment</button>');
    expect(html).not.toContain('/payment?');
  });

  it('shows the way back to a payment page that is still open', async () => {
    signedIn(workspace());
    offered({});
    const open = checkoutRow({ expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    db.on('checkouts', 'select', { data: [open], error: null });
    const html = renderToStaticMarkup(await ChoosePlanPage(params));
    expect(html).toContain('Razorpay’s page is ready.');
    expect(html).toContain('href="https://rzp.example/i/abc"');
  });

  it('offers a brand Free and Brand, priced in dollars outside India', async () => {
    signedIn(workspace({ type: 'brand', billingCountry: 'US' }));
    offered({ payments_open: false, currency: 'USD' });
    const html = renderToStaticMarkup(await ChoosePlanPage(params));
    expect(html).toContain('Three audits a month in our branding. No tracking.');
    expect(html).toContain('>Brand<');
    expect(html).toContain('$39');
    expect(html).not.toContain('Agency Starter');
    expect(html).not.toContain('GST');
  });

  it('sends anyone but the Owner, and a workspace that has a plan, to the workspace', async () => {
    signedIn(workspace({ role: 'admin' }));
    await expect(ChoosePlanPage(params)).rejects.toThrow(`redirect:/w/${W}`);
    signedIn(workspace({ planId: 'trial' }));
    await expect(ChoosePlanPage(params)).rejects.toThrow(`redirect:/w/${W}`);
    signedIn(workspace({ status: 'deletion_scheduled' }));
    await expect(ChoosePlanPage(params)).rejects.toThrow(`redirect:/w/${W}`);
  });
});

describe('/pricing (step 07 section 4.3, F8-20)', () => {
  const visit = async (query: Record<string, string> = {}) =>
    renderToStaticMarkup(
      await PricingPage({ params: Promise.resolve({}), searchParams: Promise.resolve(query) }),
    );

  it('lists the public plans from the plans table, in rupees before GST', async () => {
    const html = await visit();
    for (const name of ['Free', 'Brand', 'Agency Starter', 'Agency Growth', 'Agency Scale']) {
      expect(html).toContain(`<b>${name}</b>`);
    }
    expect(html).not.toContain('Pilot');
    expect(html).toContain('₹2,999');
    expect(html).toContain('₹24,999');
    expect(html).toContain('Custom');
    expect(html).toContain('Talk to us');
    expect(html).toContain('14-day trial.');
    expect(html).toContain('href="/sign-up"');
  });

  it('shows dollars when asked, and follows the table rather than the release', async () => {
    db.on('plans', 'select', {
      data: PLANS.map((plan) => (plan.id === 'growth' ? { ...plan, price_usd_minor: 34_900 } : plan)),
      error: null,
    });
    const html = await visit({ currency: 'usd' });
    expect(html).toContain('$349');
    expect(html).toContain('$119');
    expect(html).not.toContain('₹');
  });

  it('shows a year for ten months, from the prices table (F8-11)', async () => {
    const html = await visit({ by: 'year' });
    for (const price of ['₹29,990', '₹99,990', '₹2,49,990'])
      expect(html).toContain(`${price}<small> a year</small>`);
    expect(html).toContain('Free<small></small>');
    expect(html).toContain('href="/pricing?currency=USD&amp;by=year"');
    expect(html).toContain('href="/pricing"');
    expect(await visit({ by: 'year', currency: 'USD' })).toContain('$1,190<small> a year</small>');
  });

  it('shows agencies the founding price while places are left, and what happens after it', async () => {
    db.onRpc('founding_places_left', { data: 16, error: null });
    const html = await visit();
    expect(html).toContain('Founding price ₹5,999 for 24 months · 16 of 25 places left');
    expect(html).toContain('Founding price ₹14,999 for 24 months · 16 of 25 places left');
    expect(html.match(/Founding price/g)).toHaveLength(2);
    expect(html).toContain('we write to it 30 days before the list price applies');
    expect(await visit({ currency: 'USD', by: 'year' })).toContain(
      'Founding price $714 a year for 24 months',
    );
    db.onRpc('founding_places_left', { data: 0, error: null });
    expect(await visit()).not.toMatch(/founding/i);
  });
});
