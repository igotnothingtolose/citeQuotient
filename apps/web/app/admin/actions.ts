'use server';

import { MONITOR_EVERY_SECONDS } from '@cq/core';
import { revalidatePath } from 'next/cache';
import { setClientAlerts } from '../../lib/admin/alerts';
import {
  saveLetter,
  saveSeller,
  setCurrency,
  setGstinStatus,
  setPaymentsOpen,
} from '../../lib/admin/billing';
import { addGlobalName, removeGlobalName, type GlobalNameResult } from '../../lib/admin/ignored';
import {
  ADMIN_MESSAGES,
  requestDeadLetterAction,
  resolveAlert,
  resumeSubmissions,
  type OpsResult,
} from '../../lib/admin/ops';
import { MESSAGES } from '../../lib/auth/messages';
import { getSessionUser } from '../../lib/auth/session';
import { createClient, type AppSupabase } from '../../lib/supabase/server';
import { refundPayment } from '../../lib/admin/payments';
import {
  createPilotWorkspace,
  extendWorkspacePlan,
  readLimits,
  setWorkspacePlan,
  type AdminResult,
} from '../../lib/admin/workspaces';
import { isUuid } from '../../lib/workspaces/ids';
import type { AdminFormState, FormState } from '../(app)/states';

/*
 * The founders' actions on /admin. Each is a public POST endpoint: it needs a signed-in person, and
 * the database function it calls checks again that the person is a founder (SP-05), so anyone else
 * gets "Only the founders can do this".
 */

const MINUTES = MONITOR_EVERY_SECONDS / 60;

async function asFounder(
  run: (supabase: AppSupabase) => Promise<OpsResult>,
  notice: string,
): Promise<FormState> {
  const user = await getSessionUser();
  if (!user) return { error: MESSAGES.sessionExpired };
  const result = await run(await createClient());
  if (!result.ok) return { error: result.error };
  revalidatePath('/admin');
  return { notice };
}

/** Retry or discard one dead letter; the workers' monitor applies it within minutes. */
export async function deadLetterAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const id = formData.get('id');
  const action = formData.get('action');
  if (!isUuid(id) || (action !== 'retry' && action !== 'discard')) {
    return { error: ADMIN_MESSAGES.invalid };
  }
  return asFounder(
    (supabase) => requestDeadLetterAction(supabase, id.toLowerCase(), action),
    action === 'retry'
      ? `Retry requested. The job goes back on its queue within ${MINUTES} minutes.`
      : `Discard requested. The job is removed within ${MINUTES} minutes.`,
  );
}

export async function resumeSubmissionsAction(_previous: FormState, _formData: FormData): Promise<FormState> {
  return asFounder(resumeSubmissions, 'Submissions resumed.');
}

export async function resolveAlertAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const id = formData.get('id');
  if (!isUuid(id)) return { error: ADMIN_MESSAGES.invalid };
  return asFounder((supabase) => resolveAlert(supabase, id.toLowerCase()), 'Alert resolved.');
}

/** Client alerts for every workspace, on or off (step 14; S14-20). */
export async function clientAlertsAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const on = formData.get('on') === 'on';
  return asFounder(
    (supabase) => setClientAlerts(supabase, on),
    on
      ? 'Client alerts are on, from each project’s next check.'
      : 'Client alerts are off. What waited to go out does not.',
  );
}

// The global ignore list (step 11, F4-08) -----------------------------------------------------------

async function forGlobalNames(
  run: (supabase: AppSupabase) => Promise<GlobalNameResult>,
  what: string,
): Promise<FormState> {
  const user = await getSessionUser();
  if (!user) return { error: MESSAGES.sessionExpired };
  const result = await run(await createClient());
  if (!result.ok) return { error: result.error };
  revalidatePath('/admin');
  return {
    notice: `“${result.name}” ${what} Every tracked project’s past answers are being read again; their numbers follow.`,
  };
}

/** A name that is no brand anywhere: a publisher, a marketplace or a generic word. */
export async function addGlobalNameAction(_previous: FormState, formData: FormData): Promise<FormState> {
  return forGlobalNames(
    (supabase) => addGlobalName(supabase, { name: formData.get('name'), kind: formData.get('kind') }),
    'is ignored in every project.',
  );
}

export async function removeGlobalNameAction(_previous: FormState, formData: FormData): Promise<FormState> {
  return forGlobalNames((supabase) => removeGlobalName(supabase, formData.get('id')), 'is off the list.');
}

// Workspaces, pilots and plans (step 07 section 4.6) ----------------------------------------------

/** What was typed, so a refused form keeps it (React resets a form once its action ends). */
function typed(formData: FormData, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    names.map((name) => {
      const value = formData.get(name);
      return [name, typeof value === 'string' ? value : ''];
    }),
  );
}

async function forWorkspaces(
  run: (supabase: AppSupabase) => Promise<AdminResult>,
  notice: string,
  values: Record<string, string>,
): Promise<AdminFormState> {
  const user = await getSessionUser();
  if (!user) return { error: MESSAGES.sessionExpired, values };
  const result = await run(await createClient());
  if (!result.ok) return { error: result.error, field: result.field, values };
  revalidatePath('/admin');
  return { notice };
}

const PILOT_FIELDS = ['email', 'name', 'country'] as const;
const PLAN_FIELDS = [
  'plan',
  'days',
  'limit_projects',
  'limit_prompts',
  'limit_daily_prompts',
  'limit_audits',
];

/** A pilot workspace for an agency whose Owner has signed up (Gate 2). */
export async function createPilotAction(
  _previous: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  const values = typed(formData, PILOT_FIELDS);
  return forWorkspaces(
    (supabase) =>
      createPilotWorkspace(supabase, { email: values.email, name: values.name, country: values.country }),
    `Pilot workspace “${values.name?.trim() ?? ''}” created. Its Owner sees it the next time they sign in.`,
    values,
  );
}

/** Another plan, set by hand, with the workspace's own limits when a deal sets them. */
export async function setPlanAction(_previous: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const values = typed(formData, PLAN_FIELDS);
  return forWorkspaces(
    (supabase) =>
      setWorkspacePlan(supabase, {
        workspaceId: formData.get('workspace'),
        planId: values.plan,
        days: values.days,
        limits: readLimits((name) => values[name]),
      }),
    'Plan changed.',
    values,
  );
}

/** A trial or pilot, some days longer. */
export async function extendPlanAction(
  _previous: AdminFormState,
  formData: FormData,
): Promise<AdminFormState> {
  const values = typed(formData, ['days']);
  return forWorkspaces(
    (supabase) =>
      extendWorkspacePlan(supabase, { workspaceId: formData.get('workspace'), days: values.days }),
    `Extended by ${values.days?.trim() ?? ''} days.`,
    values,
  );
}

// Taking payment, and how workspaces pay (step 15 sections 4.3 and 4.10) ------------------------------

/** Whether anybody can pay. */
export async function paymentsOpenAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const on = formData.get('on') === 'on';
  return asFounder(
    (supabase) => setPaymentsOpen(supabase, on),
    on ? 'Payment is open.' : 'Payment is closed.',
  );
}

/** Our own company, as the next invoices name it. */
export async function sellerAction(_previous: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const values = typed(formData, ['legal_name', 'address', 'gstin', 'sac', 'email']);
  const { legal_name = '', address = '', gstin = '', sac = '', email = '' } = values;
  return forWorkspaces(
    (supabase) => saveSeller(supabase, { legalName: legal_name, address, gstin, sac, email }),
    'Saved. The next invoices carry it.',
    values,
  );
}

/** A financial year's Letter of Undertaking. */
export async function letterAction(_previous: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const values = typed(formData, ['year', 'arn']);
  return forWorkspaces(
    (supabase) => saveLetter(supabase, { year: values.year ?? '', arn: values.arn ?? '' }),
    'Saved.',
    values,
  );
}

/** What the GST portal says of a workspace's GSTIN. */
export async function gstinStatusAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const { gstin = '' } = typed(formData, ['gstin']);
  const [workspaceId, status] = [formData.get('workspace'), formData.get('status')];
  return asFounder((supabase) => setGstinStatus(supabase, { workspaceId, gstin, status }), 'Saved.');
}

/** A workspace that pays in another currency than its country's, or no longer does. */
export async function currencyAction(_previous: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const values = typed(formData, ['workspace', 'currency']);
  return forWorkspaces(
    (supabase) => setCurrency(supabase, { workspaceId: values.workspace, currency: values.currency }),
    `Its plans cost ${values.currency ?? ''} from now on.`,
    values,
  );
}

// Money that goes back (step 15 section 4.10) -------------------------------------------------------

/** Gives back all or a part of a payment, and ends the plan with it when that is ticked. */
export async function refundAction(_previous: AdminFormState, formData: FormData): Promise<AdminFormState> {
  const values = typed(formData, ['amount', 'reason', 'end_plan']);
  return forWorkspaces(
    (supabase) =>
      refundPayment(supabase, {
        paymentId: formData.get('payment'),
        amount: values.amount ?? '',
        reason: values.reason ?? '',
        endPlan: values.end_plan === 'on',
      }),
    'Asked for. Razorpay has it within seconds.',
    values,
  );
}
