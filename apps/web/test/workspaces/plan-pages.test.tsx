import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from './fake-db';
import { NO_PLAN, PLANS, usageRow } from './plan-rows';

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
const { default: BillingPage } = await import('../../app/(app)/w/[workspaceId]/billing/page');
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

/** A row of the usage meter, as the page draws it. */
const meter = (label: string, used: string, share: number, words: string, tone = '') =>
  `<b>${label}</b><span class="num">${used}</span></div>` +
  `<div class="meter mt8${tone && ` ${tone}`}" aria-hidden="true"><i style="width:${share}%"></i></div>` +
  `<p class="small muted mt8">${words}</p>`;

afterEach(() => {
  vi.useRealTimers();
});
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

describe('usage and billing (step 07)', () => {
  it('shows a trial the plans to move to, its days left and what it uses', async () => {
    signedIn(workspace({ planId: 'trial' }));
    const started = new Date(Date.now() - 6 * 86_400_000 - 60_000).toISOString();
    db.onRpc('plan_usage', { data: [usageRow('trial', started, { prompts_used: 22 })], error: null });
    const html = renderToStaticMarkup(await BillingPage(params));
    expect(html).toContain('Choose a plan');
    expect(html).toContain('8 days left in your trial.');
    expect(html).toContain('Agency Starter');
    expect(html).toContain('₹9,999');
    expect(html).toContain('Payment is not open yet.');
    expect(html).toContain('Usage in your trial');
    expect(html).toContain(meter('Client projects', '0 of 1', 0, 'Stays at 0'));
    expect(html).toContain(meter('Tracked prompts', '22 of 25', 88, 'Stays at 22 · 3 left', 'warn'));
    expect(html).toContain(meter('White-label audits', '0 of 1', 0, 'Plenty left'));
  });

  it('says a trial that is over adds nothing now, at no pace', async () => {
    signedIn(workspace({ planId: 'trial' }));
    db.onRpc('plan_usage', {
      data: [usageRow('trial', '2026-11-01T06:00:00Z', { ended: true, audits_used: 1, answers_used: 900 })],
      error: null,
    });
    const html = renderToStaticMarkup(await BillingPage(params));
    expect(html).toContain('1 Nov – 14 Nov 2026. Nothing is being added now; what you have is kept.');
    expect(html).toContain('<b>Answers collected</b><span class="num">900 · not limited</span>');
    expect(html).not.toContain('at this pace');
    expect(html).not.toContain('Limit reached');
  });

  it('shows a paid plan with its price, and the meter as section 5 works it out (F8-07, F8-08)', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-08T06:00:00Z'), toFake: ['Date'] });
    signedIn(workspace({ planId: 'starter' }));
    db.onRpc('plan_usage', {
      data: [
        usageRow('starter', '2026-11-20T18:30:00Z', {
          projects_used: 4,
          prompts_used: 86,
          audits_used: 7,
          answers_used: 4_380,
          period_end: '2026-12-20T18:30:00Z',
        }),
      ],
      error: null,
    });
    const html = renderToStaticMarkup(await BillingPage(params));
    expect(html).toContain('Agency Starter');
    expect(html).toContain('₹9,999 a month + 18% GST');
    // A billing day starts at midnight in India, half past six the evening before in UTC (S15-02).
    expect(html).toContain('21 Nov – 20 Dec 2026 · day 18 of 30. Warnings at 80% and 100%.');
    expect(html).toContain(meter('Client projects', '4 of 5', 80, 'Stays at 4 · 1 left', 'warn'));
    expect(html).toContain(meter('Tracked prompts', '86 of 100', 86, 'Stays at 86 · 14 left', 'warn'));
    expect(html).toContain('<b>Daily prompts</b><span class="num">0 of 0</span>');
    expect(html).toContain('Daily runs come with Agency Growth');
    expect(html).toContain(meter('White-label audits', '7 of 10', 70, 'Runs out around day 26'));
    expect(html).toContain('<b>Answers collected</b><span class="num">4,380 · not limited</span>');
    expect(html).toContain('About 7,300 at this pace');
  });

  it('says at a limit what waits and what goes on (F8-08)', async () => {
    signedIn(workspace({ planId: 'starter' }));
    const started = new Date(Date.now() - 6 * 86_400_000).toISOString();
    const end = new Date(Date.now() + 24 * 86_400_000).toISOString();
    db.onRpc('plan_usage', {
      data: [usageRow('starter', started, { prompts_used: 100, audits_used: 10, period_end: end })],
      error: null,
    });
    const html = renderToStaticMarkup(await BillingPage(params));
    expect(html).toContain(
      meter(
        'Tracked prompts',
        '100 of 100',
        100,
        'Stays at 100 · Limit reached: tracking keeps running; new ones wait for an upgrade or a free place',
        'full',
      ),
    );
    expect(html).toContain('new audits wait for an upgrade or the next period');
  });

  it('asks the Owner of a workspace without a plan to choose one', async () => {
    signedIn(workspace());
    db.onRpc('plan_usage', { data: [NO_PLAN], error: null });
    const html = renderToStaticMarkup(await BillingPage(params));
    expect(html).toContain('No plan yet.');
    expect(html).toContain(`href="/workspaces/${W}/plan"`);
  });

  it('keeps billing to the Owner (SP-04)', async () => {
    signedIn(workspace({ role: 'admin', planId: 'starter' }));
    const html = renderToStaticMarkup(await BillingPage(params));
    expect(html).toContain('Only the workspace’s Owner sees billing');
    expect(db.rpcCalls).toEqual([]);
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
