import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from './fake-db';
import { PLANS } from './plan-rows';

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../app/(app)/actions', () => ({ choosePlanAction: vi.fn() }));
vi.mock('next/navigation', () => ({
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
const params = { params: Promise.resolve({ workspaceId: W }), searchParams: Promise.resolve({}) };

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

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  db.on('plans', 'select', { data: PLANS, error: null });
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

  it('offers a brand Free and Brand, priced in dollars outside India', async () => {
    signedIn(workspace({ type: 'brand', billingCountry: 'US' }));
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
  const visit = async (currency?: string) =>
    renderToStaticMarkup(
      await PricingPage({
        params: Promise.resolve({}),
        searchParams: Promise.resolve(currency ? { currency } : {}),
      }),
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
    const html = await visit('usd');
    expect(html).toContain('$349');
    expect(html).toContain('$119');
    expect(html).not.toContain('₹');
  });
});
