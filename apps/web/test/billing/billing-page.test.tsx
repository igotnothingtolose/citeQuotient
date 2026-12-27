import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataExportRow, PlanStandingRow, PlanUsageRow } from '../../lib/supabase/database';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { NO_PLAN, PLANS, usageRow } from '../workspaces/plan-rows';
import {
  at,
  checkoutRow,
  DAY_18,
  detailsRow,
  INVOICE_ID,
  creditNoteRow,
  invoiceRow,
  invoiceWords,
  offerRow,
  paidRow,
  paymentRow,
  PRICES,
  unpaidRow,
  W,
} from './rows';

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../app/(app)/actions', () => ({
  changePlanAction: vi.fn(),
  cancelPlanAction: vi.fn(),
  keepPlanAction: vi.fn(),
  saveBillingDetailsAction: vi.fn(),
  requestExportAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { default: BillingPage } = await import('../../app/(app)/w/[workspaceId]/billing/page');

const params = { params: Promise.resolve({ workspaceId: W }), searchParams: Promise.resolve({}) };
const open = async () => renderToStaticMarkup(await BillingPage(params));

let db: FakeDb;

function signedIn(over: Partial<WorkspaceSummary> = {}) {
  const workspace: WorkspaceSummary = {
    id: W,
    type: 'agency',
    name: 'Northlight Digital',
    status: 'active',
    billingCountry: 'IN',
    planId: 'starter',
    deletionScheduledFor: null,
    createdAt: '2026-11-21T00:00:00Z',
    role: 'owner',
    ...over,
  };
  access.requireWorkspace.mockResolvedValue({
    user: { id: 'u1', email: 'priya@northlight.example', name: 'Priya Shah' },
    workspace,
    workspaces: [workspace],
  });
}

const usage = (row: PlanUsageRow & PlanStandingRow) => db.onRpc('plan_usage', { data: [row], error: null });

/** Section 5's meter: day 18 of 30 on Agency Starter. */
const starterUsage = (over: Partial<PlanUsageRow & PlanStandingRow> = {}) =>
  usageRow('starter', at('2026-11-21'), {
    projects_used: 4,
    prompts_used: 86,
    audits_used: 7,
    answers_used: 4_380,
    period_end: at('2026-12-21'),
    ...over,
  });

/** A row of the usage meter, as the page draws it. */
const meter = (label: string, used: string, share: number, words: string, tone = '') =>
  `<b>${label}</b><span class="num">${used}</span></div>` +
  `<div class="meter mt8${tone && ` ${tone}`}" aria-hidden="true"><i style="width:${share}%"></i></div>` +
  `<p class="small muted mt8">${words}</p>`;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  vi.clearAllMocks();
  // Where the workers' files are read: a folder on this computer.
  vi.stubEnv('NODE_ENV', 'development');
  vi.useFakeTimers({ now: DAY_18, toFake: ['Date'] });
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  db.on('plans', 'select', { data: PLANS, error: null });
  db.on('plan_prices', 'select', { data: PRICES, error: null });
  db.onRpc('billing_offer', { data: [offerRow()], error: null });
});

describe('a plan that is paid for (step 15; F8-07 to F8-13)', () => {
  beforeEach(() => {
    signedIn();
    usage(starterUsage());
    db.on('subscriptions', 'select', { data: [paidRow()], error: null });
    db.on('billing_details', 'select', {
      data: [detailsRow({ gstin: '27AAKFN4821M1ZV', gstin_status: 'active' })],
      error: null,
    });
  });

  it('shows the meter as section 5 works it out (F8-07, F8-08)', async () => {
    const html = await open();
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
    usage(starterUsage({ prompts_used: 100, audits_used: 10 }));
    const html = await open();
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

  it('shows the plan with its price and tax, and who the invoices go to (F8-09)', async () => {
    const html = await open();
    expect(html).toContain('₹9,999.00 a month + 18% GST = ₹11,798.82');
    expect(html).toContain('<span class="pill p-up">Active</span>');
    expect(html).toContain('<dt>Renews</dt><dd>21 Dec 2026</dd>');
    expect(html).toContain('<dt>Paid with</dt><dd>Visa card ending 4366 · ');
    expect(html).toContain('<dt>Currency</dt><dd>INR · follows the billing country (India)</dd>');
    expect(html).toContain('<dt>Legal name</dt><dd>Northlight Digital LLP</dd>');
    expect(html).toContain('27AAKFN4821M1ZV</span> <span class="pill p-up">Valid · active</span>');
    expect(html).toContain('IGST 18%: place of supply Maharashtra, we’re in Uttar Pradesh');
  });

  it('has the plans in a dialog, on the one it is on, and one button to cancel (F8-13)', async () => {
    const html = await open();
    expect(html).toContain('>Change plan</button>');
    expect(html).toContain('Annual · 2 months free');
    const picked = [...html.matchAll(/<input type="radio"[^>]*checked=""[^>]*>/g)].map(([radio]) => radio);
    expect(picked).toEqual([expect.stringContaining('value="starter"')]);
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Current plan<\/button>/);
    expect(html).toContain('>Cancel plan</button>');
    expect(html).toContain('You keep full access until <b>20 Dec 2026</b>');
    expect(html).toContain('The client project ended');
  });

  it('explains what Growth costs in rupees each month (F8-12)', async () => {
    const html = await open();
    expect(html).toContain('<b>About Agency Growth in INR.</b> ₹29,498.82 with GST is above the ₹15,000');
  });

  it('once cancelled shows the way back in place of changing it', async () => {
    db.on('subscriptions', 'select', { data: [paidRow({ cancel_at_period_end: true })], error: null });
    const html = await open();
    expect(html).toContain('<span class="pill p-down">Cancels 20 Dec</span>');
    expect(html).toContain('<dt>Access until</dt><dd>20 Dec 2026</dd>');
    expect(html).toContain('Keep my plan');
    expect(html).not.toContain('Change plan');
    expect(html).not.toContain('Cancel plan');
  });

  it('leads to the renewal that is ready to pay', async () => {
    db.on('checkouts', 'select', {
      data: [checkoutRow({ kind: 'renewal', plan_id: 'growth', total_minor: 2_949_882, renews_minor: null })],
      error: null,
    });
    const html = await open();
    expect(html).toContain('<b>The renewal is ready to pay.</b>');
    expect(html).toMatch(
      /<a class="btn pri" href="https:\/\/rzp\.example\/i\/abc" target="_blank" rel="noopener noreferrer">Pay ₹29,498\.82/,
    );
  });
});

describe('the Invoices card (F8-15)', () => {
  beforeEach(() => {
    signedIn();
    usage(starterUsage());
    db.on('subscriptions', 'select', { data: [paidRow()], error: null });
    db.on('billing_details', 'select', { data: [detailsRow()], error: null });
  });
  /** The table's rows, as their cells read. */
  const rows = (html: string) =>
    [...html.slice(html.indexOf('invoices-tbl')).matchAll(/<tr[^>]*>(.*?)<\/tr>/g)]
      .slice(1)
      .map(([, cells]) =>
        cells!
          .split('</td>')
          .slice(0, 5)
          .map((cell) => cell.replace(/<br\/>/g, ' ').replace(/<[^>]+>/g, '')),
      );

  it('lists what was paid, newest first, with what each invoice says and what went back', async () => {
    const older = { ...paymentRow({ id: 'p0', refunded_minor: 1_179_882 }) };
    db.on('payments', 'select', { data: [paymentRow(), older], error: null });
    db.on('invoices', 'select', {
      data: [
        { ...invoiceRow({ id: 'i0', payment_id: 'p0' }), ...invoiceWords({ number: 'INV/2026-27/0098' }) },
        invoiceRow(),
      ],
      error: null,
    });
    const note = creditNoteRow({ invoice_id: 'i0', total_minor: 1_179_882 });
    db.on('credit_notes', 'select', { data: [note], error: null });
    const html = await open();
    expect(rows(html)).toEqual([
      ['INV/2026-27/0142', '21 Nov 2026', '21 Nov – 20 Dec 2026', '₹11,798.82', 'Paid UPI AutoPay'],
      ['INV/2026-27/0098', '21 Nov 2026', '21 Nov – 20 Dec 2026', '₹11,798.82', 'Refunded UPI AutoPay'],
      ['CN/2026-27/0003', '5 Dec 2026', 'For INV/2026-27/0098', '−₹11,798.82', 'Credit note To UPI AutoPay'],
    ]);
    expect(html).toContain('>INV/2026-27/0142</button>');
    // Nobody is shown an address of a PDF, or a payment, that is not this workspace's.
    for (const table of ['payments', 'invoices', 'credit_notes'])
      expect(db.queriesOn(table, 'select')[0]?.filters).toContainEqual(['eq', 'workspace_id', W]);
  });

  it('says that an invoice is on its way, for the seconds until it is written', async () => {
    db.on('payments', 'select', { data: [paymentRow({ refunded_minor: 100 })], error: null });
    expect(rows(await open())).toEqual([
      ['On its way', '21 Nov 2026', '21 Nov – 20 Dec 2026', '₹11,798.82', 'Partly refunded UPI AutoPay'],
    ]);
  });

  it('stays after the plan has ended, and is not there before the first payment', async () => {
    expect(await open()).not.toContain('<h3>Invoices</h3>');
    db.on('payments', 'select', { data: [paymentRow()], error: null });
    db.on('invoices', 'select', { data: [invoiceRow()], error: null });
    const closes_at = at('2027-01-28');
    usage(starterUsage({ ended: true, status: 'cancelled', closes_at }));
    db.on('subscriptions', 'select', { data: [paidRow({ status: 'cancelled', closes_at })], error: null });
    const html = await open();
    expect(html).toContain('<h1>Choose a plan</h1>');
    expect(html).toContain('INV/2026-27/0142');
    expect(html).not.toContain(INVOICE_ID);
  });
});

describe('the copy of its data (F8-13, SP-33)', () => {
  const copy = (over: Partial<DataExportRow> | null) =>
    db.on('data_exports', 'select', {
      data: over && {
        workspace_id: W,
        id: '5e6f7a8b-0000-4000-8000-000000000001',
        requested_at: '2026-12-08T05:50:00Z',
        state: 'ready',
        finished_at: '2026-12-08T05:52:00Z',
        bytes: 1_437_000,
        ...over,
      },
      error: null,
    });
  /** The cancel dialog, and the card. */
  const parts = (html: string) => {
    const dialog = html.slice(html.indexOf('Cancel your plan'));
    return [
      dialog.slice(0, dialog.indexOf('</dialog>')),
      html.slice(html.indexOf('id="your-data"')),
    ] as const;
  };
  beforeEach(() => {
    signedIn();
    usage(starterUsage());
    db.on('subscriptions', 'select', { data: [paidRow()], error: null });
    copy(null);
  });

  it('is asked for in the cancel dialog, as in the prototype, and on the page', async () => {
    const [dialog, card] = parts(await open());
    expect(dialog).toContain('export every project’s metrics, prompts and fixes as CSV, with your reports.');
    expect(dialog).toContain('Raw answers stay in the app and in reports.');
    expect(dialog).toContain('Everything is kept for 30 days after the plan ends.');
    for (const part of [dialog, card])
      expect(part).toMatch(/<button type="submit"[^>]*>.*Export data<\/button>/);
    expect(card).toContain('<h3>Your data</h3>');
  });

  it('is waited for, then downloaded, then gone', async () => {
    copy({ state: 'requested', finished_at: null, bytes: null });
    for (const part of parts(await open())) {
      expect(part).toMatch(
        /<button type="button"[^>]*disabled=""[^>]*>.*Preparing(?: your data)?…<\/button>/,
      );
      expect(part).not.toContain('Export data');
    }
    copy({});
    const ready = await open();
    for (const part of parts(ready))
      expect(part).toMatch(new RegExp(`<a class="btn" href="/api/workspaces/${W}/export">.*Download data`));
    expect(ready).toContain('Download data (1.4 MB)</a>');
    expect(ready).toContain('Make a new one');
    expect(ready).toContain('<time dateTime="2026-12-15T05:52:00.000Z">15 Dec 2026</time>');
    copy({ finished_at: '2026-12-01T05:59:00Z' });
    expect(parts(await open())[1]).toContain('Export data');
    copy({ state: 'failed', bytes: null });
    const [, card] = parts(await open());
    expect(card).toContain('The last copy could not be made, and we have been told.');
    expect(card).toContain('Try again');
  });

  it('is there after the plan has ended, when it is needed most', async () => {
    const closes_at = at('2027-01-28');
    usage(starterUsage({ ended: true, status: 'cancelled', closes_at }));
    db.on('subscriptions', 'select', { data: [paidRow({ status: 'cancelled', closes_at })], error: null });
    const html = await open();
    expect(html).toContain('<h1>Choose a plan</h1>');
    expect(html.slice(html.indexOf('id="your-data"'))).toContain('Export data');
  });

  it('is not offered by a server that cannot read our storage', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const html = await open();
    expect(html).not.toContain('Export data');
    expect(html).not.toContain('id="your-data"');
    expect(html).toContain('it is kept for 30 days after the plan ends.');
    expect(db.queriesOn('data_exports', 'select')).toEqual([]);
  });
});

describe('a workspace that pays for no plan now', () => {
  const trial = (over: Parameters<typeof usageRow>[2] = {}) => {
    signedIn({ planId: 'trial' });
    const started = new Date(DAY_18.getTime() - 6 * 86_400_000 - 60_000).toISOString();
    usage(usageRow('trial', started, { prompts_used: 22, ...over }));
    db.on('subscriptions', 'select', { data: [unpaidRow('trial')], error: null });
  };

  it('on a trial sees the plans, its days left and what it uses', async () => {
    trial();
    const html = await open();
    expect(html).toContain('<h1>Choose a plan</h1>');
    expect(html).toContain('8 days left in your trial.');
    expect(html).toContain('<b>Agency Starter</b><span class="pr">₹9,999<small> a month</small></span>');
    expect(html).toContain('Starts today.');
    expect(html).toContain('<b>₹11,798.82</b> today, for 8 Dec 2026 – 7 Jan 2027.');
    expect(html).toContain('Usage in your trial');
    expect(html).toContain(meter('Client projects', '0 of 1', 0, 'Stays at 0'));
    expect(html).toContain(meter('Tracked prompts', '22 of 25', 88, 'Stays at 22 · 3 left', 'warn'));
    expect(html).toContain(meter('White-label audits', '0 of 1', 0, 'Plenty left'));
  });

  it('is asked who the invoice goes to before anything is paid', async () => {
    trial();
    const asked = await open();
    expect(asked).toContain('Add billing details');
    expect(asked).toContain('Payment comes next.');
    expect(asked).not.toContain('Continue to payment');
    db.on('billing_details', 'select', { data: [detailsRow()], error: null });
    const ready = await open();
    expect(ready).toContain('Continue to payment');
    expect(ready).toContain('<input type="hidden" name="kind" value="subscribe"/>');
  });

  it('is told while payment is not open yet', async () => {
    trial();
    db.onRpc('billing_offer', {
      data: [offerRow({ payments_open: false, seller_state: null })],
      error: null,
    });
    const html = await open();
    expect(html).toContain('Payment is not open yet.');
    expect(html).toContain('₹11,798.82');
    expect(html).not.toContain('Continue to payment');
  });

  it('is offered the founding price while places are left (F8-11)', async () => {
    trial();
    db.onRpc('billing_offer', { data: [offerRow({ founding: true, founding_left: 16 })], error: null });
    const html = await open();
    expect(html).toContain('Founding price ₹5,999 for 24 months · 16 of 25 places left');
    expect(html).toContain('<b>₹7,078.82</b> today');
  });

  it('says of a trial that is over that nothing is being added now, at no pace', async () => {
    signedIn({ planId: 'trial' });
    usage(usageRow('trial', '2026-11-01T06:00:00Z', { ended: true, audits_used: 1, answers_used: 900 }));
    db.on('subscriptions', 'select', { data: [unpaidRow('trial')], error: null });
    const html = await open();
    expect(html).toContain('Your trial has ended.');
    expect(html).toContain('1 Nov – 14 Nov 2026. Nothing is being added now; what you have is kept.');
    expect(html).toContain('<b>Answers collected</b><span class="num">900 · not limited</span>');
    expect(html).not.toContain('at this pace');
    expect(html).not.toContain('Limit reached');
  });

  it('after a pause or an end reads until when its data is kept (F8-14)', async () => {
    signedIn();
    const closes_at = at('2027-01-28');
    usage(starterUsage({ ended: true, status: 'paused', paused_at: at('2026-12-29'), closes_at }));
    db.on('subscriptions', 'select', { data: [paidRow({ status: 'paused', closes_at })], error: null });
    expect(await open()).toContain(
      'Tracking is paused since 29 Dec 2026: the renewal of Agency Starter was not paid. Your data is kept until 28 Jan 2027; choose a plan to go on where you stopped.',
    );
    usage(starterUsage({ ended: true, status: 'cancelled', closes_at }));
    db.on('subscriptions', 'select', { data: [paidRow({ status: 'cancelled', closes_at })], error: null });
    expect(await open()).toContain('Agency Starter has ended. Your data is kept until 28 Jan 2027');
  });

  it('goes to the sign-up step for its first plan', async () => {
    signedIn({ planId: null });
    usage(NO_PLAN);
    const html = await open();
    expect(html).toContain('No plan yet.');
    expect(html).toContain(`href="/workspaces/${W}/plan"`);
  });
});

it('keeps a plan that our team agreed with the customer off the shelf', async () => {
  signedIn({ planId: 'scale' });
  usage(usageRow('scale', at('2026-11-21')));
  db.on('subscriptions', 'select', { data: [unpaidRow('scale')], error: null });
  const html = await open();
  expect(html).toContain('The price we agreed with you');
  expect(html).not.toContain('Change plan');
  expect(html).not.toContain('Cancel plan');
});

it('keeps billing to the Owner (SP-04)', async () => {
  signedIn({ role: 'admin' });
  const html = await open();
  expect(html).toContain('Only the workspace’s Owner sees billing');
  expect(db.rpcCalls).toEqual([]);
  expect(db.queries).toEqual([]);
});
