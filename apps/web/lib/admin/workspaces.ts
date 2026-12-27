import { LIMIT_KINDS, type LimitKind } from '@cq/core';
import { parseEmail } from '../auth/input';
import type { AdminWorkspaceRow, CustomLimits, WorkspaceStatus, WorkspaceType } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { parseCountry } from '../workspaces/countries';
import { parseWorkspaceName } from '../workspaces/flows';
import { isUuid } from '../workspaces/ids';
import { toPlanUsage, type PlanUsage } from '../workspaces/plans';
import { ADMIN_MESSAGES } from './ops';

/*
 * The founders' workspace tools on /admin (step 07 section 4.6; G2, FD-10): every workspace with
 * its Owner, plan and usage, a pilot workspace for an agency, a plan changed by hand and a trial or
 * pilot extended. Read and written with the founder's own session; each database function checks
 * again that the caller is a founder (SP-31). The usage numbers are plan_usage's, which the
 * workspace's own screens show.
 */

export const WORKSPACE_ADMIN_MESSAGES = {
  email: 'Enter the Owner’s email address.',
  name: 'Enter the agency’s name.',
  country: 'Choose the billing country.',
  ownerUnknown:
    'No confirmed account uses that address. Ask them to sign up and confirm their email, then try again.',
  planUnavailable: 'That plan is not for this kind of workspace.',
  days: 'Enter a number of days from 1 to 365.',
  daysNotForPlan: 'Only a trial or a pilot runs for a number of days.',
  limits: 'Each limit is a whole number from 0 to 100,000, or empty for the plan’s own.',
  noEnd: 'Only a trial or a pilot has an end date to extend.',
  paid: 'This workspace pays for its plan, so its Owner changes or cancels it on the billing page.',
  gone: 'That workspace no longer exists. Reload the page.',
  // Step 15: what has to be in before anybody can pay.
  sellerMissing: 'Enter our own details first: every invoice names them.',
  sellerInvalid:
    'Check our details: the name and address are needed, the GSTIN has 15 characters, the SAC 4 to 8 digits, and the email address is a full one.',
  lutInvalid: 'Write the financial year as 2026-27, and the ARN with its 15 letters and digits.',
  gstinChanged: 'Its Owner has entered another GSTIN since. Reload the page and look that one up.',
  workspace: 'Choose a workspace.',
  currency: 'Choose a currency that our plans have prices in.',
  currencyWithoutPlan: 'It has no plan yet. Its Owner chooses one first, such as the trial.',
  currencyInUse:
    'Its price was agreed in its currency. Once that plan has ended, change the plan by hand first, then the currency.',
  refundAmount: 'Enter an amount of at least 1.00, and no more than what is left of the payment.',
  refundReason: 'Write a reason of up to 200 characters. The credit note prints it.',
  refundTooLate: 'Razorpay gives nothing back 6 months after a payment.',
  refundUnderWay: 'A refund of this payment is already being asked for. Reload the page to see how it went.',
  paymentGone: 'That payment is not in our books. Reload the page.',
} as const;

export interface AdminWorkspace {
  readonly id: string;
  readonly name: string;
  readonly type: WorkspaceType;
  readonly status: WorkspaceStatus;
  readonly billingCountry: string;
  readonly createdAt: string;
  readonly ownerEmail: string | null;
  /** The founders' limits over the plan's, by kind; null when the plan's own apply. */
  readonly customLimits: CustomLimits | null;
  readonly usage: PlanUsage;
}

export function toAdminWorkspace(row: AdminWorkspaceRow): AdminWorkspace {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status: row.status,
    billingCountry: row.billing_country,
    createdAt: row.created_at,
    ownerEmail: row.owner_email,
    customLimits: row.custom_limits,
    usage: toPlanUsage(row),
  };
}

/** Every workspace, newest first (at most 500), for the founders. */
export async function fetchAdminWorkspaces(supabase: AppSupabase): Promise<AdminWorkspace[]> {
  const { data, error } = await supabase.rpc('admin_workspaces');
  if (error) throw new Error(`The workspaces could not be read (${error.code ?? 'error'})`);
  return data.map(toAdminWorkspace);
}

export type AdminResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: string;
      /** The form field the refusal is about, to mark it. */
      readonly field?: string;
    };

/** A refusal from one of the founders' workspace functions, in words. */
export function adminRefusal(error: { readonly code?: string; readonly hint?: string }): AdminResult {
  switch (error.hint) {
    case 'not_founder':
      return { ok: false, error: ADMIN_MESSAGES.notFounder };
    case 'owner_unknown':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.ownerUnknown, field: 'email' };
    case 'invalid_name':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.name, field: 'name' };
    case 'invalid_country':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.country, field: 'country' };
    case 'plan_unavailable':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.planUnavailable, field: 'plan' };
    case 'invalid_days':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.days, field: 'days' };
    case 'invalid_limits':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.limits, field: 'limits' };
    case 'plan_has_no_end':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.noEnd };
    case 'plan_is_paid':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.paid };
    case 'workspace_not_found':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.gone };
    case 'seller_missing':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.sellerMissing };
    case 'seller_invalid':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.sellerInvalid };
    case 'lut_invalid':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.lutInvalid, field: 'lut' };
    case 'gstin_changed':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.gstinChanged };
    case 'currency_unpriced':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.currency, field: 'currency' };
    case 'currency_without_plan':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.currencyWithoutPlan, field: 'workspace' };
    case 'currency_in_use':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.currencyInUse, field: 'workspace' };
    case 'refund_amount':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.refundAmount, field: 'amount' };
    case 'refund_reason':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.refundReason, field: 'reason' };
    case 'refund_too_late':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.refundTooLate };
    case 'refund_under_way':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.refundUnderWay };
    case 'payment_unknown':
      return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.paymentGone };
    default:
      return {
        ok: false,
        error: error.code === '42501' ? ADMIN_MESSAGES.notFounder : ADMIN_MESSAGES.failed,
      };
  }
}

/** A pilot workspace for an agency whose Owner has a confirmed account (Gate 2). */
export async function createPilotWorkspace(
  supabase: AppSupabase,
  input: { email: unknown; name: unknown; country: unknown },
): Promise<AdminResult> {
  const email = parseEmail(input.email);
  if (!email) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.email, field: 'email' };
  const name = parseWorkspaceName(input.name);
  if (!name) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.name, field: 'name' };
  const country = parseCountry(input.country);
  if (!country) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.country, field: 'country' };
  const { error } = await supabase.rpc('admin_create_pilot_workspace', {
    p_owner_email: email,
    p_name: name,
    p_billing_country: country,
  });
  return error ? adminRefusal(error) : { ok: true };
}

/** A whole number of days, 1 to 365, or null when left empty. Undefined when it is neither. */
export function readDays(value: unknown): number | null | undefined {
  const typed = typeof value === 'string' ? value.trim() : '';
  if (typed === '') return null;
  if (!/^\d{1,3}$/.test(typed)) return undefined;
  const days = Number(typed);
  return days >= 1 && days <= 365 ? days : undefined;
}

/**
 * The limits typed in the plan dialog, one field per kind (`limit_projects` and so on): a whole
 * number sets the workspace's own, empty leaves the plan's. Null when one is not a whole number.
 */
export function readLimits(read: (name: string) => unknown): CustomLimits | null {
  const limits: CustomLimits = {};
  for (const kind of LIMIT_KINDS) {
    const raw = read(`limit_${kind}`);
    const typed = typeof raw === 'string' ? raw.trim().replace(/[,\s]/g, '') : '';
    if (typed === '') continue;
    if (!/^\d{1,6}$/.test(typed) || Number(typed) > 100_000) return null;
    limits[kind] = Number(typed);
  }
  return limits;
}

/** Moves a workspace to another plan by hand, with its own limits when a deal sets them. */
export async function setWorkspacePlan(
  supabase: AppSupabase,
  input: { workspaceId: unknown; planId: unknown; days: unknown; limits: CustomLimits | null },
): Promise<AdminResult> {
  if (!isUuid(input.workspaceId)) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.gone };
  if (typeof input.planId !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(input.planId)) {
    return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.planUnavailable, field: 'plan' };
  }
  const days = readDays(input.days);
  if (days === undefined) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.days, field: 'days' };
  if (!input.limits) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.limits, field: 'limits' };
  const { error } = await supabase.rpc('admin_set_plan', {
    p_workspace_id: input.workspaceId.toLowerCase(),
    p_plan_id: input.planId,
    p_days: days,
    p_limits: Object.keys(input.limits).length > 0 ? input.limits : null,
  });
  return error ? adminRefusal(error) : { ok: true };
}

/** A trial or pilot, some days longer: from its end, or from today once it has ended. */
export async function extendWorkspacePlan(
  supabase: AppSupabase,
  input: { workspaceId: unknown; days: unknown },
): Promise<AdminResult> {
  if (!isUuid(input.workspaceId)) return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.gone };
  const days = readDays(input.days);
  if (days === undefined || days === null) {
    return { ok: false, error: WORKSPACE_ADMIN_MESSAGES.days, field: 'days' };
  }
  const { error } = await supabase.rpc('admin_extend_plan', {
    p_workspace_id: input.workspaceId.toLowerCase(),
    p_days: days,
  });
  return error ? adminRefusal(error) : { ok: true };
}

/** "Own limits: 60 prompts, audits not limited", for the table; null without any. */
export function customLimitsLine(limits: CustomLimits | null): string | null {
  if (!limits) return null;
  const words: Record<LimitKind, string> = {
    projects: 'projects',
    prompts: 'prompts',
    daily_prompts: 'daily prompts',
    audits: 'audits',
  };
  const parts = LIMIT_KINDS.filter((kind) => kind in limits).map((kind) => {
    const value = limits[kind];
    return value === null || value === undefined
      ? `${words[kind]} not limited`
      : `${value.toLocaleString('en-IN')} ${words[kind]}`;
  });
  return parts.length > 0 ? `Own limits: ${parts.join(', ')}` : null;
}
