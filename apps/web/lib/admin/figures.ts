import { plural } from '@cq/audit';
import {
  addMonths,
  COST_DAYS,
  costShare,
  converted,
  DAY_MS,
  dayOf,
  formatMoney,
  formatPrice,
  FOUNDING_PLACES,
  LEAST_COST_DAYS,
  monthPrice,
  resultsOf,
  startOfDay,
  TIGHT_SHARE,
  type Currency,
} from '@cq/billing';
import { formatCount, formatDollars, formatPercent } from '@cq/core';
import type {
  AdminAccountCostRow,
  AdminBusinessRow,
  AdminFeesRow,
  AdminIncomeRow,
  AdminStatusCodeRow,
} from '../supabase/database';
import type { AppSupabase } from '../supabase/server';

/*
 * How the business does, on the founders' /admin (step 15 sections 4.1 and 4.9; F8-07, F8-16, F8-21): who
 * pays, what the month brought in and cost, what each account costs us beside its price, what Razorpay kept,
 * and how DataForSEO answered. The database adds up, `@cq/billing` works out shares and margins, and this
 * file puts them in words. Read with the founder's own session; each function checks it again (SP-31).
 */

/** Payment fees are listed for this many months, the current one included. */
export const FEE_MONTHS = 6;

export interface Tile {
  readonly label: string;
  readonly value: string;
  readonly detail: string;
}

export interface MonthSpend {
  /** DataForSEO: answers, pages and screenshots. */
  readonly data: string;
  /** The model API. */
  readonly models: string;
  /** What sharing answers between accounts saved; null while no answer is in. */
  readonly shared: string | null;
}

export interface AccountCost {
  readonly id: string;
  readonly name: string;
  readonly plan: string;
  /** Null, as its price, for an account that pays nothing. */
  readonly currency: Currency | null;
  readonly price: string | null;
  /** "₹99,990 a year", when that is how it pays. */
  readonly yearly: string | null;
  readonly cost: string;
  /** "in 12 days", for an account that is younger than the time that the others are counted over. */
  readonly days: string | null;
  /** Null for an account that pays nothing, or when it cannot be said, which `noShare` explains. */
  readonly share: string | null;
  readonly noShare: string | null;
  readonly tight: boolean;
  readonly saved: string;
}

export interface FeeLine {
  readonly key: string;
  /** "December 2026". */
  readonly month: string;
  readonly payments: string;
  readonly collected: string;
  /** What Razorpay kept, the GST on it, and its share of what was collected. Null until it has told us. */
  readonly kept: { readonly fee: string; readonly gst: string; readonly share: string | null } | null;
}

export interface StatusLine {
  readonly code: string;
  readonly words: string;
  readonly requests: number;
}

export interface StatusCodes {
  readonly lines: readonly StatusLine[];
  /** "1,836 brought an answer and 12 are still with DataForSEO." */
  readonly rest: string;
}

export interface Figures {
  readonly tiles: readonly Tile[];
  readonly spend: MonthSpend;
  readonly accounts: readonly AccountCost[];
  readonly fees: readonly FeeLine[];
  readonly codes: StatusCodes;
}

export async function fetchFigures(supabase: AppSupabase, now: Date): Promise<Figures> {
  const firstOfMonth = `${dayOf(now).slice(0, 7)}-01`;
  const month = startOfDay(firstOfMonth).toISOString();
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();
  const [business, income, fees, accounts, codes] = await Promise.all([
    supabase.rpc('admin_business', { p_month: month }),
    supabase.rpc('admin_income', { p_from: month, p_to: now.toISOString() }),
    supabase.rpc('admin_fees', {
      p_since: startOfDay(addMonths(firstOfMonth, 1 - FEE_MONTHS)).toISOString(),
    }),
    supabase.rpc('admin_account_costs', { p_since: ago(COST_DAYS) }),
    supabase.rpc('admin_status_codes', { p_since: ago(1) }),
  ]);
  const error = business.error ?? income.error ?? fees.error ?? accounts.error ?? codes.error;
  const [row] = business.data ?? [];
  if (error || !row || !income.data || !fees.data || !accounts.data || !codes.data)
    throw new Error(`The business figures could not be read (${error?.code ?? 'error'})`);
  return {
    tiles: businessTiles(row, income.data),
    spend: monthSpend(row),
    accounts: accountCosts(accounts.data, now),
    fees: feeLines(fees.data),
    codes: statusCodes(codes.data),
  };
}

// The figures on top -------------------------------------------------------------------------------

/** An amount without its paise or cents: "₹1,58,940". */
const rounded = (minor: number, currency: Currency) => formatPrice(Math.round(minor / 100) * 100, currency);

/** A share that can be below zero: "87%", "−12%". */
const signed = (share: number) => formatPercent(share, 0).replace('-', '−');

/** The prototype's six figures. What there is nothing to say about gets words, never a guess (SP-35). */
export function businessTiles(row: AdminBusinessRow, income: readonly AdminIncomeRow[]): Tile[] {
  const cost = row.data_micros + row.llm_micros;
  const results = resultsOf(
    income.map((each) => ({
      currency: each.currency,
      netMinor: each.net_minor,
      feeCurrency: each.fee_currency,
      feeMinor: each.fee_minor,
      totalWithoutFeeMinor: each.total_without_fee_minor,
    })),
    cost,
  );
  const ending = row.trials_ending;
  const besides = results.apart.map(({ currency, netMinor }) => rounded(netMinor, currency)).join(' and ');
  return [
    {
      label: 'Paying agencies',
      value: formatCount(row.paying_agencies),
      detail: `${row.founding_taken} of ${FOUNDING_PLACES} founding places used`,
    },
    {
      label: 'Brand customers',
      value: formatCount(row.paying_brands),
      detail: `${row.annual_brands} on annual billing`,
    },
    {
      label: 'Trials running',
      value: formatCount(row.trials),
      detail: [
        ending === 0 ? 'None ends within 7 days' : `${ending} ${ending === 1 ? 'ends' : 'end'} within 7 days`,
        ...(row.pilots > 0 ? [plural(row.pilots, 'pilot')] : []),
      ].join(' · '),
    },
    {
      label: 'Revenue this month',
      value: results.rupeesMinor > 0 ? rounded(results.rupeesMinor, 'INR') : '—',
      detail: [
        results.inRupees === null
          ? 'Nobody has paid for this month yet'
          : `About ${rounded(results.dollarsMinor, 'USD')} · ${formatPercent(results.inRupees, 0)} in INR`,
        ...(besides ? [`and ${besides}, not counted here`] : []),
      ].join(', '),
    },
    {
      label: 'Data and LLM cost',
      value: cost > 0 ? formatDollars(cost) : '—',
      detail: cost > 0 ? 'This month to date' : 'Nothing spent this month yet',
    },
    {
      label: 'Gross margin',
      value: results.margin === null ? '—' : signed(results.margin),
      detail:
        results.margin === null ? 'No revenue to hold the costs against' : 'After data, LLM and payment fees',
    },
  ];
}

export function monthSpend(row: AdminBusinessRow): MonthSpend {
  const { answers, reused, saved_micros: saved } = row;
  return {
    data: formatDollars(row.data_micros),
    models: formatDollars(row.llm_micros),
    shared:
      answers === 0
        ? null
        : reused === 0
          ? 'No answer was reused this month: nobody asked what somebody else had asked in the same hour.'
          : `${formatPercent(reused / answers)} of answers this month were reused from an identical prompt asked in the same hour, saving ${formatDollars(saved)} of collection cost.`,
  };
}

// What each account costs us -----------------------------------------------------------------------

/** Accounts that pay first, those with the tightest margin on top; then what the others cost. */
export function accountCosts(rows: readonly AdminAccountCostRow[], now: Date): AccountCost[] {
  return rows
    .map((row) => {
      const { price_minor: priceMinor, interval, currency } = row;
      const price =
        priceMinor === null || interval === null || currency === null
          ? null
          : { priceMinor, interval, currency };
      const days = (now.getTime() - Date.parse(row.since)) / DAY_MS;
      return { row, price, days, share: price && costShare(row.cost_micros, days, price) };
    })
    .sort(
      (a, b) =>
        Number(b.price !== null) - Number(a.price !== null) ||
        (b.share ?? -1) - (a.share ?? -1) ||
        b.row.cost_micros - a.row.cost_micros,
    )
    .map(({ row, price, days, share }) => ({
      id: row.workspace_id,
      name: row.workspace_name,
      plan: `${row.plan_name ?? 'No plan'}${row.founding ? ' · founding' : ''}`,
      currency: price && price.currency,
      price: price && formatPrice(monthPrice(price), price.currency),
      yearly: price?.interval === 'year' ? `${formatPrice(price.priceMinor, price.currency)} a year` : null,
      cost: formatDollars(row.cost_micros),
      days: days < COST_DAYS ? `in ${plural(Math.max(1, Math.ceil(days)), 'day')}` : null,
      share: share === null ? null : formatPercent(share),
      noShare:
        price === null || share !== null
          ? null
          : days < LEAST_COST_DAYS
            ? 'Too early to say'
            : `No rate for ${price.currency}`,
      tight: share !== null && share > TIGHT_SHARE,
      saved: formatDollars(row.saved_micros),
    }));
}

// What Razorpay kept -------------------------------------------------------------------------------

const MONTH_NAME = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** A line per month and currency, the latest month first; payments whose fee is not known yet have their own. */
export const feeLines = (rows: readonly AdminFeesRow[]): FeeLine[] =>
  rows.map((row) => {
    const { month, currency, total_minor: total, fee_currency: settled, fee_minor: fee } = row;
    // Razorpay settles in rupees, whatever the customer paid in.
    const inTheirs = settled && converted(fee ?? 0, settled, currency);
    return {
      key: [month, currency, settled].join(' '),
      month: MONTH_NAME.format(new Date(`${month}-01T00:00:00Z`)),
      payments: formatCount(row.payments),
      collected: formatMoney(total, currency),
      kept: settled && {
        fee: formatMoney(fee ?? 0, settled),
        gst: formatMoney(row.fee_tax_minor ?? 0, settled),
        share: inTheirs === null ? null : formatPercent(inTheirs / total, 2),
      },
    };
  });

// How DataForSEO answered --------------------------------------------------------------------------

/** What each code means for us: always listed, so that a zero can be read. */
const KNOWN_CODES: readonly { readonly codes: readonly number[]; readonly words: string }[] = [
  { codes: [40102], words: 'No results, still billed' },
  { codes: [40101], words: 'Engine error, retried once' },
  { codes: [40205], words: 'Hourly duplicate-task cap' },
  { codes: [40200, 40210], words: 'Balance too low' },
  { codes: [40207], words: 'Our server’s IP address refused' },
];
const ANSWERED = 20000;
/** Taken in, handed on, or waiting in DataForSEO's queue. */
const WAITING: readonly (number | null)[] = [20100, 40601, 40602];

export function statusCodes(rows: readonly AdminStatusCodeRow[]): StatusCodes {
  const count = (codes: readonly (number | null)[]) =>
    rows.reduce((sum, row) => sum + (codes.includes(row.status_code) ? row.requests : 0), 0);
  const listed = new Set([...KNOWN_CODES.flatMap(({ codes }) => codes), ANSWERED, ...WAITING]);
  const others = rows.filter(({ status_code: code }) => !listed.has(code));
  const waiting = count(WAITING);
  return {
    lines: [
      ...KNOWN_CODES.map(({ codes, words }) => ({
        code: codes.join(' / '),
        words,
        requests: count(codes),
      })),
      ...others.map(({ status_code: code, message, requests }) => ({
        code: code === null ? '—' : String(code),
        // DataForSEO's own words, or ours for a request that never came back.
        words: message ?? 'No reason given',
        requests,
      })),
    ],
    rest: `${plural(count([ANSWERED]), 'request')} brought an answer${waiting > 0 ? `, and ${formatCount(waiting)} ${waiting === 1 ? 'is' : 'are'} still with DataForSEO` : ''}.`,
  };
}
