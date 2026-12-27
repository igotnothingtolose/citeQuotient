import { QUEUES } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { PLANS, usageRow } from '../workspaces/plan-rows';
import {
  accountCostRow,
  accountRow,
  adminPaymentRow,
  booksRow,
  businessRow,
  refundRow,
  SELLER,
} from './rows';

const session = vi.hoisted(() => ({ requireConsentedUser: vi.fn(), getSessionUser: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/auth/session', () => session);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const { default: AdminPage } = await import('../../app/admin/page');

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    taken_at: ago(2),
    queues: Object.fromEntries(
      QUEUES.map((name) => [
        name,
        {
          waiting: name === 'collect' ? 14 : 0,
          active: 0,
          delayed: 0,
          failed: 0,
          oldest_waiting_seconds: name === 'collect' ? 125 : null,
          processed: ['submit', 'collect', 'fetch', 'alert'].includes(name),
        },
      ]),
    ),
    balance_micros: 142_600_000,
    daily_spend_micros: 3_840_000,
    daily_budget_micros: null,
    failure_rates: {
      chatgpt: { finished: 100, failed: 1 },
      gemini: { finished: 40, failed: 10 },
      ai_overview: { finished: 10, failed: 0 },
      ai_mode: { finished: 0, failed: 0 },
    },
    dead_letters: 1,
    ...overrides,
  };
}

const DEAD = {
  id: '00000000-0000-4000-8000-0000000000d1',
  queue: 'collect',
  job_id: 'collect:task-1',
  job_name: 'collect',
  data: { taskId: 'task-1' },
  error: 'DataForSEO did not answer',
  attempts: 5,
  failed_at: ago(30),
  state: 'dead',
  requested_at: null,
  resolved_at: null,
};

let db: FakeDb;

/** A founder on a console where nothing has happened yet. */
function signedInFounder(): void {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  session.requireConsentedUser.mockResolvedValue({ id: 'u1', email: 'founder@example.com', name: null });
  db.on('platform_admins', 'select', { data: [{ user_id: 'u1' }], error: null });
  db.on('plans', 'select', { data: PLANS, error: null });
  for (const rpc of [
    'admin_workspaces',
    'admin_payments',
    'admin_billing_accounts',
    'admin_tracking_volume',
    'admin_audits',
    'admin_income',
    'admin_fees',
    'admin_account_costs',
    'admin_status_codes',
    'admin_books',
  ])
    db.onRpc(rpc, { data: [], error: null });
  db.onRpc('admin_business', { data: [businessRow()], error: null });
}

async function render(): Promise<string> {
  return renderToStaticMarkup(await AdminPage());
}

describe('/admin', () => {
  beforeEach(signedInFounder);

  it('asks for a signed-in person, and is not there for anyone but the founders', async () => {
    db.on('platform_admins', 'select', { data: [], error: null });
    await expect(AdminPage()).rejects.toThrow('not-found');
    expect(session.requireConsentedUser).toHaveBeenCalledWith('/admin');
    expect(db.queriesOn('ops_snapshots')).toEqual([]);
    expect(db.queriesOn('dead_letters')).toEqual([]);
    expect(db.queriesOn('global_ignored_names')).toEqual([]);
  });

  it('shows queues, dead letters, the balance, the day’s spend and the failure rate per engine', async () => {
    db.on('ops_snapshots', 'select', { data: [snapshot()], error: null });
    db.on('dead_letters', 'select', { data: [DEAD], error: null }, { data: [], error: null });
    const html = await render();

    expect(html).toContain('Platform health');
    expect(html).toContain('Our team only. Customers never see this.');
    for (const name of QUEUES) expect(html).toContain(`<span class="mono">${name}</span>`);
    expect(html).toContain('2m 05s');
    expect(html).toContain('no worker yet');
    expect(html).toContain('$142.60');
    expect(html).toContain('$3.84');
    expect(html).toContain('no daily budget set');
    expect(html).toContain('25.0%');
    expect(html).toContain('too few to alert');
    expect(html).toContain('No tasks ended');
    expect(html).toContain('collect:task-1');
    expect(html).toContain('Inspect');
    expect(html).toContain('&quot;taskId&quot;: &quot;task-1&quot;');
    expect(html).toContain('>Retry<');
    expect(html).toContain('>Discard<');
    expect(html).toContain('No open alerts.');
  });

  it('shows the pause with its reason, and lets resuming settle its alert', async () => {
    db.on('ops_snapshots', 'select', { data: [snapshot()], error: null });
    db.on('ops_flags', 'select', {
      data: [{ value: { code: 40210, message: 'Insufficient funds.', since: ago(9) }, updated_at: ago(9) }],
      error: null,
    });
    db.on(
      'ops_alerts',
      'select',
      {
        data: [
          {
            id: '00000000-0000-4000-8000-0000000000a1',
            kind: 'payment_required',
            subject: '',
            message: 'DataForSEO refused tasks for lack of funds (40210).',
            raised_at: ago(9),
            last_seen_at: ago(9),
            times_seen: 1,
            resolved_at: null,
          },
        ],
        error: null,
      },
      { data: [], error: null },
    );
    const html = await render();
    expect(html).toContain('New submissions are paused.');
    expect(html).toContain('(40210)');
    expect(html).toContain('Insufficient funds.');
    expect(html).toContain('Resume submissions');
    expect(html).toContain('Out of funds');
    expect(html).toContain('Resolved by resuming');
  });

  it('says what it does not know before the workers have reported', async () => {
    const html = await render();
    expect(html).toContain('The workers have not reported yet.');
    expect(html).toContain('No snapshot yet');
    expect(html).toContain('Not read');
    expect(html).toContain('No dead letters');
    // No unknown amount shows as zero; the planned volume's "$0.0017 an answer" is a rate, not one.
    expect(html).not.toMatch(/\$0\.00(?!\d)/);
  });

  it('warns when the workers’ monitor has stopped writing snapshots', async () => {
    db.on('ops_snapshots', 'select', { data: [snapshot({ taken_at: ago(20) })], error: null });
    const html = await render();
    expect(html).toContain('This snapshot is 20m 00s old.');
  });
});

describe('/admin: how the business does (step 15 sections 4.1 and 4.9; F8-07, F8-16)', () => {
  beforeEach(signedInFounder);

  const ok = (data: unknown) => ({ data, error: null });

  it('shows who pays, what the month brought in and cost, and how DataForSEO answered', async () => {
    db.on('ops_snapshots', 'select', ok([snapshot()]));
    db.onRpc(
      'admin_business',
      ok([
        businessRow({
          paying_agencies: 9,
          founding_taken: 9,
          trials: 6,
          data_micros: 61_200_000,
          llm_micros: 18_300_000,
          answers: 1_000,
          reused: 112,
          saved_micros: 7_400_000,
        }),
      ]),
    );
    const paid = { currency: 'INR', fee_currency: 'INR', total_without_fee_minor: 0 };
    db.onRpc('admin_income', ok([{ ...paid, net_minor: 15_894_000, fee_minor: 475_230 }]));
    db.onRpc('admin_status_codes', ok([{ status_code: 40102, message: 'No Search Results.', requests: 12 }]));
    const html = await render();
    expect(html).toContain('<div class="v num">9</div><div class="d">9 of 25 founding places used</div>');
    expect(html).toContain('<div class="v num">₹1,58,940</div>');
    expect(html).toContain('<div class="v num">$79.50</div>');
    expect(html).toContain('with ₹93 to the dollar');
    expect(html).toContain('<dt>DataForSEO, this month</dt><dd>$61.20</dd>');
    expect(html).toContain('<dt>Model API, this month</dt><dd>$18.30</dd>');
    expect(html).toContain('11.2% of answers this month were reused');
    expect(html).toContain('<td class="mono">40102</td><td>No results, still billed</td>');
    expect(html).toContain('40102 is stored as “no answer” and never retried.');
  });

  it('lists what each account costs us beside its price, and what Razorpay kept', async () => {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    db.onRpc(
      'admin_account_costs',
      ok([
        accountCostRow({ since }),
        accountCostRow({ since, workspace_id: 'tight', cost_micros: 58_170_000, price_minor: 1_499_900 }),
        accountCostRow({ since, workspace_id: 'free', price_minor: null, interval: null }),
      ]),
    );
    const month = { month: '2026-12', currency: 'INR', payments: 1, total_minor: 1_179_882 };
    db.onRpc(
      'admin_fees',
      ok([
        { ...month, fee_currency: 'INR', fee_minor: 35_278, fee_tax_minor: 6_350 },
        { ...month, fee_currency: null, fee_minor: null, fee_tax_minor: null },
      ]),
    );
    const html = await render();
    expect(html).toContain('href="#costs"');
    expect(html).toContain('Our cost per account');
    expect(html).toContain('<td class="r num">16.2%</td>');
    expect(html).toContain('<b class="warnnum">36.1%</b>');
    expect(html).toContain('Pays nothing');
    expect(html).toContain('about 2.99% in India and 3.99% on international cards');
    expect(html).toContain(
      '<td class="r num">₹352.78</td><td class="r num">₹63.50</td><td class="r num">2.99%</td>',
    );
    expect(html).toContain('Not known yet');
  });

  it('leads to the books of each month for the accountant, or says what they wait for', async () => {
    const waiting = { month: '2026-11', invoices: 1, unprinted: 2, made_at: null, bytes: null };
    db.onRpc('admin_books', ok([booksRow(), booksRow(waiting)]));
    const html = await render();
    expect(html).toContain('Books for the accountant');
    expect(html).toContain('<b>December 2026</b>');
    expect(html).toContain('href="/api/admin/books/2026-12"');
    expect(html).toContain('482 KB, made 31 Dec 2026, 22:00 UTC');
    expect(html).toContain('<b>November 2026</b>');
    expect(html).toContain('Waits for 2 PDFs');
    expect(html).not.toContain('/api/admin/books/2026-11');
  });

  it('says that there is nothing yet, before anybody pays', async () => {
    const html = await render();
    expect(html).toContain('Nobody has paid for this month yet');
    expect(html).toContain('No costs yet');
    expect(html).toContain('No fees yet');
    expect(html).toContain('Nothing in the books yet');
  });
});

describe('/admin: workspaces, pilots and plans (step 07 section 4.6)', () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const workspace = (
    id: string,
    name: string,
    type: 'agency' | 'brand',
    usage: ReturnType<typeof usageRow>,
    extra: Record<string, unknown> = {},
  ) => ({
    ...usage,
    id,
    name,
    type,
    status: 'active',
    billing_country: 'IN',
    created_at: daysAgo(10),
    owner_email: `owner@${name.toLowerCase().replace(/\s+/g, '')}.example`,
    custom_limits: null,
    ...extra,
  });

  beforeEach(signedInFounder);

  it('lists every workspace with its Owner, plan and usage against the limits', async () => {
    db.onRpc('admin_workspaces', {
      data: [
        workspace(
          'w-pilot',
          'Northlight Digital',
          'agency',
          usageRow('pilot', daysAgo(10), { projects_used: 2, prompts_used: 40, audits_used: 3 }),
        ),
        workspace('w-scale', 'Lakeview Media', 'agency', usageRow('scale', daysAgo(40)), {
          custom_limits: { prompts: 1200, audits: null },
        }),
        workspace('w-new', 'Brindle', 'brand', {
          ...usageRow('brand', daysAgo(1)),
          plan_id: null,
          plan_name: null,
          kind: null,
          started_at: null,
          ends_at: null,
          period_start: null,
          period_end: null,
        }),
      ],
      error: null,
    });
    const html = await render();
    expect(html).toContain('href="#workspaces"');
    expect(html).toContain('Northlight Digital');
    expect(html).toContain('owner@northlightdigital.example');
    expect(html).toContain('Pilot · 20 days left');
    expect(html).toContain('White-label');
    expect(html).toContain('2 of 3 client projects');
    expect(html).toContain('40 of 100 prompts');
    expect(html).toContain('3 of 10 audits');
    expect(html).toContain('Own limits: 1,200 prompts, audits not limited');
    expect(html).toContain('Nothing can be added until the workspace has a plan.');
    expect(html.match(/>Change plan</g)?.length).toBe(3 * 2);
    // Only the pilot has an end to extend.
    expect(html).toContain('The pilot ends on');
    expect(html.match(/>Extend</g)?.length).toBe(2);
    // An agency is offered the agency plans and the trial; a brand the brand plans.
    expect(html).toContain('<option value="scale">Agency Scale</option>');
    expect(html).toContain(
      '<option value="free" selected="">Free</option><option value="brand">Brand</option>',
    );
    expect(html).not.toContain('<option value="brand">Brand</option><option value="starter">');
  });

  it('sets up pilots on the pilot plan’s terms, from the plans table', async () => {
    db.onRpc('admin_workspaces', { data: [], error: null });
    const html = await render();
    expect(html).toContain('No workspaces yet');
    expect(html).toContain('New pilot workspace');
    expect(html).toContain(
      'free for 30 days: 3 client projects, 100 prompts, 10 audits, white-label reports',
    );
    expect(html).toContain('Its Owner signs up and confirms their email first.');
    expect(html).toContain('<option value="IN" selected="">India</option>');
    expect(html).toContain('Create pilot workspace');
  });
});

describe('/admin: names that are no brand in any project (step 11 section 4.4; F4-08)', () => {
  beforeEach(signedInFounder);

  it('lists them by what they are, each to be taken off, with a form that adds one', async () => {
    db.on('global_ignored_names', 'select', {
      data: [
        { id: '1', name: 'Amazon', kind: 'marketplace' },
        { id: '2', name: 'G2', kind: 'publisher' },
        { id: '3', name: 'सीआरएम', kind: 'generic' },
      ],
      error: null,
    });
    const html = await render();
    expect(html).toContain('href="#ignored-names"');
    expect(html).toContain('Names that are no brand');
    // What a change does, and what the list never does to a rival the agency tracks.
    expect(html).toContain('has every tracked project’s past answers read again, at no cost');
    expect(html).toContain('A project that tracks one of them as a rival still counts it.');
    expect(html).toContain('All 3 names');
    expect(html).toContain('Publishers, review sites and communities (1)');
    expect(html).toContain('Marketplaces and shops (1)');
    expect(html).toContain('Generic words (1)');
    for (const name of ['Amazon', 'G2', 'सीआरएम'])
      expect(html).toContain(`<span class="sr">Take off </span>${name}`);
    expect(html).toContain('<option value="publisher">Publisher, review site or community</option>');
    expect(html).toContain('Add to the list');
    // Nothing is asked, and nothing searched, until somebody types or clicks.
    expect(html).not.toContain('On the list already');
    expect(html.slice(html.indexOf('id="ignored-names"'))).not.toContain('<dialog');
  });
});

describe('/admin: the planned tracking volume (step 08 section 7)', () => {
  beforeEach(signedInFounder);

  const row = (project: string, name: string, weekly: number, daily: number, tracking = true) => ({
    workspace_id: '6f1c2a3b-0000-4000-8000-000000000009',
    workspace_name: 'Fernhill Growth Partners',
    workspace_type: 'agency',
    plan_name: tracking ? 'Agency Growth' : 'Free',
    tracking,
    project_id: project,
    project_name: name,
    weekly_prompts: weekly,
    daily_prompts: daily,
  });

  it('plans a Growth-sized project at the volume formula’s answers and cost (F2-18)', async () => {
    db.onRpc('admin_tracking_volume', {
      data: [
        row('7a2b3c4d-0000-4000-8000-0000000000a1', 'Ledgerline', 270, 30),
        row('7a2b3c4d-0000-4000-8000-0000000000a2', 'Untracked brand', 4, 0, false),
      ],
      error: null,
    });
    const html = await render();
    expect(html).toContain('Tracking volume, planned');
    expect(html).toContain(
      '$0.0017 an answer (DataForSEO’s $0.0012 and up to $0.0005 of extraction), 4.33 weeks',
    );
    expect(html).toContain('270 weekly · 30 daily');
    expect(html).toContain('Daily prompts every day at 02:00 UTC');
    expect(html).toContain('17,629<br/><span class="small muted">24,829 at 3 daily runs</span>');
    expect(html).toContain('$29.97<br/><span class="small muted">$42.21 at 3 daily runs</span>');
    expect(html).toContain('Free, which does not track');
    expect(html).toContain('Not tracked');
    // The untracked project adds nothing to the total.
    expect(html).toContain('<b>1</b> project tracked, weekly checks on');
    expect(html).toContain('<b>17,629</b> answers and <b>$29.97</b> a month planned');
  });
});

describe('/admin: instant audits, timed and costed (step 10; Gate 1)', () => {
  beforeEach(signedInFounder);

  const audit = (overrides: Record<string, unknown> = {}) => ({
    id: '7a2b3c4d-0000-4000-8000-0000000000b1',
    workspace_name: 'Northlight Digital',
    domain: 'corvana.com',
    brand_name: 'Corvana CRM',
    market: 'IN',
    language: 'en',
    questions: 20,
    state: 'published',
    failure: null,
    created_at: ago(60),
    started_at: ago(60),
    published_at: ago(52),
    timing: {
      closed: 400,
      published: 462,
      engines: { gemini: { requested: 60, answered: 56, median: 95, last: 398, live: 9 } },
    },
    answers_requested: 240,
    answers_returned: 236,
    cost_micros: 730_000,
    model_micros: 134_000,
    currency: 'USD',
    pdf_bytes: 640_000,
    ...overrides,
  });

  it('holds the published ones against Gate 1 and lists each with its times, answers and cost', async () => {
    db.onRpc('admin_audits', {
      data: [
        audit(),
        audit({
          id: '7a2b3c4d-0000-4000-8000-0000000000b2',
          timing: { published: 640 },
          cost_micros: 1_200_000,
        }),
      ],
      error: null,
    });
    const html = await render();
    expect(html).toContain('href="#audits"');
    expect(html).toContain('Gate 1 asks for a link inside 10 minutes of the start');
    expect(html).toContain('within 15% of the plan, $0.76 for 20 questions');
    expect(html).toContain('<b>2</b> published, <b>1</b> of them inside 10 minutes');
    expect(html).toContain('<b class="num">7m 42s</b>');
    expect(html).toContain('<b class="num warnnum">10m 40s</b>');
    expect(html).toContain('236 of 240 answers, 9 asked again');
    expect(html).toContain('Gemini: 56 of 60, half within 1m 35s, the last at 6m 38s, 9 asked again');
    expect(html).toContain(
      '$0.73<br/><span class="small muted">4% under plan</span><br/><span class="small muted">DataForSEO $0.60</span>',
    );
    expect(html).toContain('$1.20<br/><span class="small warnnum">58% over plan</span>');
  });

  it('says when there is nothing to hold against it', async () => {
    db.onRpc('admin_audits', { data: [], error: null });
    expect(await render()).toContain('No audits yet');
    db.onRpc('admin_audits', { data: [audit({ state: 'collecting', cost_micros: 0 })], error: null });
    const html = await render();
    expect(html).toContain('None is published yet');
    expect(html).toContain('Collecting answers');
    expect(html).toContain('Not added up yet');
  });
});

describe('/admin: the switch for client alerts (step 14 section 7; S14-20)', () => {
  beforeEach(signedInFounder);
  const card = async () => {
    const html = await render();
    const from = html.indexOf('id="client-alerts"');
    return html.slice(from, html.indexOf('</section>', from));
  };

  it('is off to begin with, and asks for the replay to be read before it is turned on', async () => {
    const html = await card();
    expect(html).toContain('<b>Off.</b> Nobody is told anything, and the Alerts page says so.');
    expect(html).toContain('Turn client alerts on?');
    expect(html).toContain('Do this once you have both read the false-alarm replay (pnpm alerts:replay).');
    expect(html).toContain('<input type="hidden" name="on" value="on"/>');
  });

  it('says since when they are on, and turns them off again', async () => {
    db.on('ops_flags', 'select', {
      data: [{ value: { since: '2026-12-28T09:30:00Z' }, updated_at: '2026-12-28T09:30:01Z' }],
      error: null,
    });
    const html = await card();
    expect(html).toContain('<b>On</b> since 28 Dec 2026, 09:30 UTC.');
    expect(html).toContain('Turn client alerts off?');
    expect(html).toContain('<input type="hidden" name="on" value=""/>');
  });
});

describe('/admin: payments, and giving them back (step 15 section 4.10)', () => {
  beforeEach(signedInFounder);
  const card = async () => {
    const html = await render();
    const from = html.indexOf('id="payments"');
    return html.slice(from, html.indexOf('</section>', from));
  };

  it('shows what was paid and what went back, and offers what is left of it', async () => {
    db.onRpc('admin_payments', {
      data: [
        adminPaymentRow({
          refunded_minor: 500_000,
          refunds: [refundRow({ state: 'sent', credit_note: 'CN/2026-27/0003' })],
        }),
        adminPaymentRow({ id: 'p2', applied: false, invoice_number: null, plan_runs: false }),
      ],
      error: null,
    });
    const html = await card();
    expect(html).toContain('<b>Northlight Digital</b>');
    expect(html).toContain('INV/2026-27/0142');
    expect(html).toContain('<b class="num">₹5,000.00</b> · 4 Dec 2026');
    expect(html).toContain('<span class="mono">CN/2026-27/0003</span>');
    expect(html).toContain('On its way to the customer');
    expect(html).toContain('value="6,798.82"');
    // Money for nothing has no invoice, and no plan to end with it.
    expect(html).toContain('<span class="tag warn">Paid for nothing</span>');
    expect(html).toContain('No invoice');
    expect(html).toContain('value="11,798.82"');
    expect(html.match(/name="end_plan"/g)).toHaveLength(1);
    expect(html).not.toContain('Older payments');
  });

  it('keeps the older ones out of the way, and says when there are none', async () => {
    expect(await card()).toContain('No payments yet');
    const many = Array.from({ length: 17 }, (_, index) => adminPaymentRow({ id: `p${index}` }));
    db.onRpc('admin_payments', { data: many, error: null });
    expect(await card()).toContain('<summary class="small">Older payments (2)</summary>');
  });
});

describe('/admin: taking payment, and how workspaces pay (step 15 sections 4.3 and 4.10)', () => {
  beforeEach(signedInFounder);
  const section = async (from: string) => {
    const html = await render();
    const start = html.indexOf(from);
    expect(start, from).toBeGreaterThan(-1);
    return html.slice(start, html.indexOf('</section>', start));
  };

  it('says what is missing before anybody can pay, and does not offer the switch yet', async () => {
    const html = await section('id="billing"');
    expect(html).toContain('<b>Not open.</b> Every plan says so, and nobody can pay.');
    expect(html).toContain('Not entered yet. Payment opens once it is.');
    expect(html).toContain('is missing, so customers abroad cannot pay.');
    expect(html).toContain('Not yet. The worker does so every night at 03:00 in India');
    expect(html).not.toContain('Open payment');
  });

  it('shows our company and offers the switch', async () => {
    db.on('seller_details', 'select', { data: [SELLER], error: null });
    const closed = await section('id="billing"');
    expect(closed).toContain('Example Software Private Limited');
    expect(closed).toContain('GSTIN <span class="mono">09AAMCA7316R1ZW</span> (Uttar Pradesh)');
    expect(closed).toContain('Open payment?');
    expect(closed).toContain('<input type="hidden" name="on" value="on"/>');

    const since = '2027-01-03T10:12:00Z';
    db.on('ops_flags', 'select', {
      data: [{ key: 'payments_open', value: { since }, updated_at: since }],
      error: null,
    });
    const open = await section('id="billing"');
    expect(open).toContain('<b>Open</b> since 3 Jan 2027, 10:12 UTC.');
    expect(open).toContain('Close payment?');
  });

  it('lists the GSTINs to look up, and keeps the others at hand', async () => {
    expect(await section('id="gstins"')).toContain('None to look up');
    db.onRpc('admin_billing_accounts', {
      data: [
        accountRow(),
        accountRow({ workspace_id: 'w2', workspace_name: 'Acme', gstin_status: 'inactive' }),
        accountRow({ workspace_id: 'w3', gstin: null, gstin_status: null }),
      ],
      error: null,
    });
    const html = await section('id="gstins"');
    expect(html).toContain('<td class="mono">27AAKFN4821M1ZV</td>');
    expect(html).toContain('It is not active');
    expect(html).toContain('Looked up (1)');
    expect(html).toContain('<span class="tag warn">Not active</span>');
    expect(html).toContain('href="https://www.gst.gov.in/" target="_blank" rel="noopener noreferrer"');
  });

  it('shows who pays in another currency, and offers those that still can', async () => {
    expect(await section('Currency exceptions')).toContain('None.');
    db.onRpc('admin_billing_accounts', {
      data: [
        accountRow({ workspace_name: 'Dollar Agency', currency: 'USD' }),
        accountRow({ workspace_id: 'w2', workspace_name: 'Paid Agency', currency: 'USD', priced: true }),
        accountRow({ workspace_id: 'w3', workspace_name: 'Rupee Agency' }),
      ],
      error: null,
    });
    const html = await section('Currency exceptions');
    expect(html).toContain('<b>Dollar Agency</b> (India) pays in <b>USD</b>');
    expect(html.match(/Back to INR/g)).toHaveLength(1);
    expect(html).toContain('It has paid in it');
    expect(html).toContain('<option value="w3">Rupee Agency (India, INR)</option>');
    expect(html).not.toContain('Paid Agency (India');
    // Pounds can be chosen once our plans have prices in them (gap G3).
    expect(html).toContain('<option value="USD" selected="">USD</option>');
    expect(html).not.toContain('<option value="GBP"');
  });
});
