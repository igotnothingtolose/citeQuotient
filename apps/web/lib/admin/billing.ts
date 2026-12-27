import { plural } from '@cq/audit';
import {
  addDays,
  allPrices,
  checkGstin,
  CURRENCIES,
  dayOf,
  financialYear,
  GSTIN_STATUSES,
  gstinFault,
  longDay,
  PAYMENTS_OPEN_FLAG,
  RECONCILED_FLAG,
  type Currency,
  type GstinStatus,
  type PlanPriceColumns,
} from '@cq/billing';
import { formatDateTime } from '../format';
import type { AdminBillingAccountRow, OpsFlagRow, SellerDetailsRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { countryName } from '../workspaces/countries';
import { isUuid } from '../workspaces/ids';
import { adminRefusal, WORKSPACE_ADMIN_MESSAGES, type AdminResult } from './workspaces';

/*
 * What has to be in before anybody can pay, and what one of us looks up or decides about how a workspace
 * pays (step 15 sections 4.3 and 4.10; F8-09, F8-10, F8-17, gap G9). Read and written with the founder's own
 * session; each database function checks again that the caller is a founder (SP-31).
 */

/** Said this long before a financial year begins: its Letter of Undertaking takes a few days to file. */
const LUT_AHEAD_DAYS = 31;
/** The worker compares once a night, so an older comparison means that it does not. */
const COMPARED_WITHIN_MS = 26 * 3_600_000;

export interface Letter {
  /** The financial year: "2026-27". */
  readonly year: string;
  readonly arn: string;
}

export interface BillingSettings {
  /** Since when workspaces can pay; null while they cannot. */
  readonly openSince: string | null;
  /** Our own company, as every invoice names it; null until it is entered. */
  readonly seller: SellerDetailsRow | null;
  /** Our Letters of Undertaking, the latest first. */
  readonly letters: readonly Letter[];
  /** What a letter that is not in means: customers abroad cannot pay, or could not from 1 April on. */
  readonly letterMissing: string | null;
  /** The year that the form offers. */
  readonly nextLetter: string;
  /** What the last nightly comparison with Razorpay found, and whether one of us has to look. */
  readonly compared: { readonly words: string; readonly wrong: boolean };
}

export async function fetchBillingSettings(supabase: AppSupabase, now: Date): Promise<BillingSettings> {
  const [flags, sellers, letters] = await Promise.all([
    supabase
      .from('ops_flags')
      .select('key, value, updated_at')
      .in('key', [PAYMENTS_OPEN_FLAG, RECONCILED_FLAG]),
    supabase.from('seller_details').select('legal_name, address, state, gstin, sac, email'),
    supabase
      .from('seller_luts')
      .select('financial_year, arn')
      .order('financial_year', { ascending: false })
      .limit(10),
  ]);
  const error = flags.error ?? sellers.error ?? letters.error;
  if (error || !flags.data || !sellers.data || !letters.data)
    throw new Error(`The billing settings could not be read (${error?.code ?? 'error'})`);

  const flag = (key: string) => flags.data.find((row) => row.key === key);
  const open = flag(PAYMENTS_OPEN_FLAG);
  const since = open?.value.since;
  const today = dayOf(now);
  const thisYear = financialYear(today);
  const soon = financialYear(addDays(today, LUT_AHEAD_DAYS));
  const has = (year: string) => letters.data.some((row) => row.financial_year === year);
  return {
    openSince: open ? (typeof since === 'string' ? since : open.updated_at) : null,
    seller: sellers.data[0] ?? null,
    letters: letters.data.map(({ financial_year, arn }) => ({ year: financial_year, arn })),
    letterMissing: !has(thisYear)
      ? `${thisYear} is missing, so customers abroad cannot pay.`
      : !has(soon)
        ? `${soon} is needed from ${longDay(`${soon.slice(0, 4)}-04-01`)}, or customers abroad cannot pay.`
        : null,
    nextLetter: has(thisYear) ? financialYear(addDays(today, 365)) : thisYear,
    compared: comparedWords(flag(RECONCILED_FLAG), now),
  };
}

function comparedWords(flag: OpsFlagRow | undefined, now: Date): BillingSettings['compared'] {
  if (!flag)
    return {
      words: 'Not yet. The worker does so every night at 03:00 in India, once it has Razorpay’s keys.',
      wrong: false,
    };
  const count = (key: string): number => {
    const value = flag.value[key];
    return typeof value === 'number' ? value : 0;
  };
  const differences = count('differences');
  const what = `${formatDateTime(flag.updated_at)}: ${plural(count('mandates'), 'mandate')} and ${plural(count('payments'), 'payment')}`;
  if (now.getTime() - Date.parse(flag.updated_at) > COMPARED_WITHIN_MS)
    return { words: `Not since ${what}. Look at the worker’s log.`, wrong: true };
  return differences === 0
    ? { words: `${what}, all as in our books.`, wrong: false }
    : { words: `${what}, with ${plural(differences, 'difference')}: see the alerts.`, wrong: true };
}

export interface GstinLine {
  readonly workspaceId: string;
  readonly workspace: string;
  readonly legalName: string;
  readonly gstin: string;
  readonly status: GstinStatus;
}

export interface CurrencyLine {
  readonly workspaceId: string;
  readonly workspace: string;
  readonly country: string;
  readonly currency: Currency;
  /** What it pays in without an exception. */
  readonly usual: Currency;
  /** It has a price already, so its currency stays. */
  readonly fixed: boolean;
}

export interface BillingAccounts {
  /** Nobody has looked at the GST portal yet. */
  readonly toLookUp: readonly GstinLine[];
  readonly lookedUp: readonly GstinLine[];
  /** Workspaces that pay in another currency than their country's. */
  readonly exceptions: readonly CurrencyLine[];
  /** Workspaces that an exception can be made for. */
  readonly choices: readonly CurrencyLine[];
}

export function toBillingAccounts(rows: readonly AdminBillingAccountRow[]): BillingAccounts {
  const gstins = rows.flatMap(({ workspace_id, workspace_name, legal_name, gstin, gstin_status }) =>
    gstin === null || gstin_status === null
      ? []
      : [
          {
            workspaceId: workspace_id,
            workspace: workspace_name,
            legalName: legal_name ?? '',
            gstin,
            status: gstin_status,
          },
        ],
  );
  const currencies = rows.flatMap((row) =>
    row.currency === null
      ? []
      : [
          {
            workspaceId: row.workspace_id,
            workspace: row.workspace_name,
            country: countryName(row.billing_country),
            currency: row.currency,
            usual: row.usual_currency,
            fixed: row.priced,
          },
        ],
  );
  return {
    toLookUp: gstins.filter(({ status }) => status === 'unchecked'),
    lookedUp: gstins.filter(({ status }) => status !== 'unchecked'),
    exceptions: currencies.filter(({ currency, usual }) => currency !== usual),
    choices: currencies
      .filter(({ currency, usual, fixed }) => !fixed && currency === usual)
      .sort((a, b) => a.workspace.localeCompare(b.workspace, 'en-GB')),
  };
}

/** The currencies that our plans have prices in, which an exception can be made for. */
export const pricedCurrencies = (plans: readonly PlanPriceColumns[]): Currency[] => {
  const prices = allPrices(plans, []);
  return CURRENCIES.filter((currency) => prices.some((price) => price.currency === currency));
};

export async function fetchBillingAccounts(supabase: AppSupabase): Promise<BillingAccounts> {
  const { data, error } = await supabase.rpc('admin_billing_accounts');
  if (error) throw new Error(`How the workspaces pay could not be read (${error.code ?? 'error'})`);
  return toBillingAccounts(data);
}

/** The founders' switch. Payment opens once our own details are in. */
export async function setPaymentsOpen(supabase: AppSupabase, on: boolean): Promise<AdminResult> {
  const { error } = await supabase.rpc('set_payments_open', { p_on: on });
  return error ? adminRefusal(error) : { ok: true };
}

/** Our own company, as the next invoices name it. Those that are written keep what they say. */
export async function saveSeller(
  supabase: AppSupabase,
  input: {
    readonly legalName: string;
    readonly address: string;
    readonly gstin: string;
    readonly sac: string;
    readonly email: string;
  },
): Promise<AdminResult> {
  const check = checkGstin(input.gstin);
  if (!check.ok) return { ok: false, error: gstinFault(check.reason), field: 'gstin' };
  const { error } = await supabase.rpc('save_seller_details', {
    p_legal_name: input.legalName,
    p_address: input.address,
    p_gstin: check.gstin,
    p_sac: input.sac.trim(),
    p_email: input.email.trim(),
  });
  return error ? adminRefusal(error) : { ok: true };
}

export async function saveLetter(
  supabase: AppSupabase,
  { year, arn }: { readonly year: string; readonly arn: string },
): Promise<AdminResult> {
  const { error } = await supabase.rpc('save_seller_lut', {
    p_financial_year: year.trim(),
    p_arn: arn.replace(/\s/g, ''),
  });
  return error ? adminRefusal(error) : { ok: true };
}

/** What the GST portal says of the GSTIN that was looked up. */
export async function setGstinStatus(
  supabase: AppSupabase,
  input: { readonly workspaceId: unknown; readonly gstin: string; readonly status: unknown },
): Promise<AdminResult> {
  const status = GSTIN_STATUSES.find((each) => each === input.status);
  if (!isUuid(input.workspaceId) || !status) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.gone };
  const { error } = await supabase.rpc('admin_set_gstin_status', {
    p_workspace_id: input.workspaceId.toLowerCase(),
    p_gstin: input.gstin,
    p_status: status,
  });
  return error ? adminRefusal(error) : { ok: true };
}

/** Another currency than the billing country's, or that one again (section 4.10). */
export async function setCurrency(
  supabase: AppSupabase,
  input: { readonly workspaceId: unknown; readonly currency: unknown },
): Promise<AdminResult> {
  if (!isUuid(input.workspaceId))
    return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.workspace, field: 'workspace' };
  const currency = CURRENCIES.find((each) => each === input.currency);
  if (!currency) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.currency, field: 'currency' };
  const { error } = await supabase.rpc('admin_set_currency', {
    p_workspace_id: input.workspaceId.toLowerCase(),
    p_currency: currency,
  });
  return error ? adminRefusal(error) : { ok: true };
}
