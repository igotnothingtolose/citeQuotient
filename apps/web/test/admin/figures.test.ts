import { describe, expect, it } from 'vitest';
import {
  accountCosts,
  businessTiles,
  feeLines,
  fetchFigures,
  monthSpend,
  statusCodes,
} from '../../lib/admin/figures';
import type { AdminFeesRow, AdminIncomeRow } from '../../lib/supabase/database';
import { fakeDb } from '../workspaces/fake-db';
import { accountCostRow, businessRow } from './rows';

/* How the business does, on the founders' /admin (step 15 sections 4.1 and 4.9; F8-07, F8-16, F8-21). */

const NOW = new Date('2026-12-08T06:00:00Z');

const income = (over: Partial<AdminIncomeRow> = {}): AdminIncomeRow => ({
  currency: 'INR',
  net_minor: 0,
  fee_currency: 'INR',
  fee_minor: 0,
  total_without_fee_minor: 0,
  ...over,
});

describe('the figures on top', () => {
  const tiles = (row = businessRow(), rows: readonly AdminIncomeRow[] = []) =>
    businessTiles(row, rows).map(({ label, value, detail }) => [label, value, detail]);

  it('are the prototype’s six, in its words', () => {
    const row = businessRow({
      paying_agencies: 9,
      founding_taken: 9,
      paying_brands: 4,
      annual_brands: 1,
      trials: 6,
      trials_ending: 2,
      data_micros: 78_100_000,
      llm_micros: 18_300_000,
    });
    // ₹1,12,847 and $495.62, and ₹5,022 of fees, which are $54.
    const rows = [
      income({ net_minor: 11_284_700, fee_minor: 334_200 }),
      income({ currency: 'USD', net_minor: 49_562, fee_minor: 168_000 }),
    ];
    expect(tiles(row, rows)).toEqual([
      ['Paying agencies', '9', '9 of 25 founding places used'],
      ['Brand customers', '4', '1 on annual billing'],
      ['Trials running', '6', '2 end within 7 days'],
      ['Revenue this month', '₹1,58,940', 'About $1,709 · 71% in INR'],
      ['Data and LLM cost', '$96.40', 'This month to date'],
      ['Gross margin', '91%', 'After data, LLM and payment fees'],
    ]);
  });

  it('say in words what there is nothing to say about yet', () => {
    expect(tiles()).toEqual([
      ['Paying agencies', '0', '0 of 25 founding places used'],
      ['Brand customers', '0', '0 on annual billing'],
      ['Trials running', '0', 'None ends within 7 days'],
      ['Revenue this month', '—', 'Nobody has paid for this month yet'],
      ['Data and LLM cost', '—', 'Nothing spent this month yet'],
      ['Gross margin', '—', 'No revenue to hold the costs against'],
    ]);
  });

  it('count pilots apart, and show a month that cost more than it brought in', () => {
    const row = businessRow({ trials: 1, trials_ending: 1, pilots: 2, data_micros: 15_000_000 });
    const of = tiles(row, [income({ currency: 'USD', net_minor: 1_000 })]);
    expect(of[2]).toEqual(['Trials running', '1', '1 ends within 7 days · 2 pilots']);
    expect(of[5]).toEqual(['Gross margin', '−50%', 'After data, LLM and payment fees']);
  });

  it('leave pounds out of the sum, and say so, until there is a rate for them', () => {
    const [, , , revenue] = tiles(businessRow(), [
      income({ net_minor: 930_000 }),
      income({ currency: 'GBP', net_minor: 9_500 }),
    ]);
    expect(revenue).toEqual([
      'Revenue this month',
      '₹9,300',
      'About $100 · 100% in INR, and £95, not counted here',
    ]);
  });
});

describe('the month’s spend', () => {
  it('tells what sharing answers saved, in the prototype’s sentence', () => {
    const row = businessRow({
      data_micros: 61_200_000,
      llm_micros: 18_300_000,
      answers: 10_000,
      reused: 1_120,
      saved_micros: 7_400_000,
    });
    expect(monthSpend(row)).toEqual({
      data: '$61.20',
      models: '$18.30',
      shared:
        '11.2% of answers this month were reused from an identical prompt asked in the same hour, saving $7.40 of collection cost.',
    });
    expect(monthSpend({ ...row, reused: 0, saved_micros: 0 }).shared).toBe(
      'No answer was reused this month: nobody asked what somebody else had asked in the same hour.',
    );
    expect(monthSpend(businessRow()).shared).toBeNull();
  });
});

describe('our cost per account', () => {
  it('holds each against its price a month, the tightest first, and marks those above 30%', () => {
    const lines = accountCosts(
      [
        accountCostRow(),
        accountCostRow({
          workspace_id: 'saffron',
          workspace_name: 'Saffron Signal Media',
          plan_name: 'Agency Growth',
          founding: true,
          price_minor: 1_499_900,
          cost_micros: 58_170_000,
          saved_micros: 2_300_000,
        }),
        accountCostRow({
          workspace_id: 'brindle',
          workspace_name: 'Brindle Pet Foods',
          plan_name: 'Brand',
          currency: 'USD',
          price_minor: 39_000,
          interval: 'year',
          cost_micros: 2_400_000,
          saved_micros: 200_000,
        }),
      ],
      NOW,
    );
    expect(lines).toEqual([
      expect.objectContaining({
        name: 'Saffron Signal Media',
        plan: 'Agency Growth · founding',
        price: '₹14,999',
        cost: '$58.17',
        share: '36.1%',
        tight: true,
        saved: '$2.30',
      }),
      {
        id: accountCostRow().workspace_id,
        name: 'Northlight Digital',
        plan: 'Agency Starter',
        currency: 'INR',
        price: '₹9,999',
        yearly: null,
        cost: '$17.40',
        days: null,
        share: '16.2%',
        noShare: null,
        tight: false,
        saved: '$1.10',
      },
      expect.objectContaining({
        name: 'Brindle Pet Foods',
        currency: 'USD',
        price: '$32.50',
        yearly: '$390 a year',
        share: '7.4%',
      }),
    ]);
  });

  it('says why an account has no share, and lists those that pay nothing after the others', () => {
    const free = { currency: 'INR' as const, price_minor: null, interval: null };
    const lines = accountCosts(
      [
        accountCostRow({
          workspace_id: 'trial',
          plan_name: '14-day trial',
          ...free,
          cost_micros: 30_000_000,
        }),
        accountCostRow({ workspace_id: 'none', plan_name: null, ...free, cost_micros: 40_000_000 }),
        accountCostRow({ workspace_id: 'new', since: '2026-12-05T18:00:00Z' }),
        accountCostRow({ workspace_id: 'pounds', currency: 'GBP', price_minor: 9_500 }),
        accountCostRow({ workspace_id: 'young', since: '2026-11-26T06:00:00Z', cost_micros: 6_960_000 }),
      ],
      NOW,
    );
    expect(lines.map(({ id, plan, days, share, noShare }) => [id, plan, days, share, noShare])).toEqual([
      ['young', 'Agency Starter', 'in 12 days', '16.2%', null],
      ['new', 'Agency Starter', 'in 3 days', null, 'Too early to say'],
      ['pounds', 'Agency Starter', null, null, 'No rate for GBP'],
      ['none', 'No plan', null, null, null],
      ['trial', '14-day trial', null, null, null],
    ]);
  });
});

describe('payment fees', () => {
  it('gives the fee, the GST to claim back and the fee’s share, month by month', () => {
    const row = (over: Partial<AdminFeesRow>): AdminFeesRow => ({
      month: '2026-12',
      currency: 'INR',
      payments: 1,
      total_minor: 1_179_882,
      fee_currency: 'INR',
      fee_minor: 35_278,
      fee_tax_minor: 6_350,
      ...over,
    });
    const lines = feeLines([
      row({ payments: 12, total_minor: 12 * 1_179_882, fee_minor: 12 * 35_278, fee_tax_minor: 12 * 6_350 }),
      row({ fee_currency: null, fee_minor: null, fee_tax_minor: null }),
      // $119 is ₹11,067 here, and Razorpay tells its fee in rupees.
      row({
        month: '2026-11',
        currency: 'USD',
        total_minor: 11_900,
        fee_minor: 44_157,
        fee_tax_minor: 7_948,
      }),
      row({ month: '2026-11', currency: 'GBP', total_minor: 9_500 }),
    ]);
    expect(lines.map(({ key: _, ...line }) => line)).toEqual([
      {
        month: 'December 2026',
        payments: '12',
        collected: '₹1,41,585.84',
        kept: { fee: '₹4,233.36', gst: '₹762.00', share: '2.99%' },
      },
      { month: 'December 2026', payments: '1', collected: '₹11,798.82', kept: null },
      {
        month: 'November 2026',
        payments: '1',
        collected: '$119.00',
        kept: { fee: '₹441.57', gst: '₹79.48', share: '3.99%' },
      },
      {
        month: 'November 2026',
        payments: '1',
        collected: '£95.00',
        kept: { fee: '₹352.78', gst: '₹63.50', share: null },
      },
    ]);
    expect(new Set(lines.map(({ key }) => key)).size).toBe(4);
  });
});

describe('the provider’s status codes', () => {
  it('always lists the prototype’s, and any other that came, in DataForSEO’s words', () => {
    const codes = statusCodes([
      { status_code: 20000, message: 'Ok.', requests: 1_836 },
      { status_code: 40102, message: 'No Search Results.', requests: 12 },
      { status_code: 40101, message: 'Search Engine Error.', requests: 3 },
      { status_code: 20100, message: 'Task Created.', requests: 11 },
      { status_code: 40602, message: 'Task In Queue.', requests: 1 },
      { status_code: 40210, message: 'Insufficient Funds.', requests: 2 },
      { status_code: 40501, message: 'Invalid Field.', requests: 1 },
      { status_code: null, message: 'DataForSEO never returned the task.', requests: 1 },
    ]);
    expect(codes.lines.map(({ code, words, requests }) => [code, words, requests])).toEqual([
      ['40102', 'No results, still billed', 12],
      ['40101', 'Engine error, retried once', 3],
      ['40205', 'Hourly duplicate-task cap', 0],
      ['40200 / 40210', 'Balance too low', 2],
      ['40207', 'Our server’s IP address refused', 0],
      ['40501', 'Invalid Field.', 1],
      ['—', 'DataForSEO never returned the task.', 1],
    ]);
    expect(codes.rest).toBe('1,836 requests brought an answer, and 12 are still with DataForSEO.');
    expect(statusCodes([]).rest).toBe('0 requests brought an answer.');
  });
});

describe('reading them', () => {
  const answered = () => {
    const db = fakeDb();
    db.onRpc('admin_business', { data: [businessRow()], error: null });
    for (const rpc of ['admin_income', 'admin_fees', 'admin_account_costs', 'admin_status_codes'])
      db.onRpc(rpc, { data: [], error: null });
    return db;
  };

  it('asks for the month since midnight in India, 30 days of costs, a day of codes and 6 months of fees', async () => {
    const db = answered();
    // Already January in India.
    const figures = await fetchFigures(db.client, new Date('2026-12-31T19:00:00Z'));
    expect(figures.accounts).toEqual([]);
    expect(Object.fromEntries(db.rpcCalls.map(({ name, args }) => [name, args]))).toEqual({
      admin_business: { p_month: '2026-12-31T18:30:00.000Z' },
      admin_income: { p_from: '2026-12-31T18:30:00.000Z', p_to: '2026-12-31T19:00:00.000Z' },
      admin_fees: { p_since: '2026-07-31T18:30:00.000Z' },
      admin_account_costs: { p_since: '2026-12-01T19:00:00.000Z' },
      admin_status_codes: { p_since: '2026-12-30T19:00:00.000Z' },
    });
  });

  it('fails as a whole when one cannot be read, rather than show a part', async () => {
    const db = answered();
    db.onRpc('admin_fees', { data: null, error: { code: '42501', message: 'no' } });
    await expect(fetchFigures(db.client, NOW)).rejects.toThrow('could not be read (42501)');
  });
});
