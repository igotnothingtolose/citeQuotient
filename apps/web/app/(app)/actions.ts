'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { alertsHref } from '../../lib/alerts/address';
import {
  setChannel,
  setMuted,
  setMyTimeZone,
  setQuietHours,
  setRecipient,
  setRule,
} from '../../lib/alerts/flows';
import { connectUrl, disconnect, slackApp } from '../../lib/alerts/slack';
import { beginAttempt } from '../../lib/alerts/slack-state';
import { text } from '../../lib/auth/input';
import { MESSAGES } from '../../lib/auth/messages';
import { createAudit, deleteAudit, extendLink, printAgain, runAudit } from '../../lib/audits/flows';
import { startTracking } from '../../lib/audits/start';
import { clientIpFrom, originFrom } from '../../lib/auth/request';
import { getSessionUser, type SessionUser } from '../../lib/auth/session';
import {
  askForExport,
  askForPage,
  cancelPlan,
  changeAtRenewal,
  keepPlan,
  saveDetails,
  startPayment,
  type Bought,
  type Outcome,
  type TypedDetails,
} from '../../lib/billing/flows';
import { emailLinkOrigin, emailTransport } from '../../lib/email/send';
import { createClient, type AppSupabase } from '../../lib/supabase/server';
import { fetchMyWorkspaces, type WorkspaceSummary } from '../../lib/workspaces/access';
import { rememberWorkspace } from '../../lib/workspaces/cookie';
import { formatDate } from '../../lib/format';
import {
  acceptInvite,
  cancelDeletion,
  cancelInvite,
  changeRole,
  createWorkspace,
  editPromptText,
  removeMember,
  requestDeletion,
  resendInvite,
  sendInvites,
  type InviteResult,
  type TeamContext,
} from '../../lib/workspaces/flows';
import { addProduct, aliasNotice, removeName, saveName } from '../../lib/workspaces/aliases';
import { saveBranding } from '../../lib/workspaces/branding';
import { readBranding, type BrandingField } from '../../lib/workspaces/branding-rules';
import { labelNotice, removeDomainLabel, setDomainLabel } from '../../lib/workspaces/domain-labels';
import {
  FACT_CHANGED_NOTICE,
  FACT_REMOVED_NOTICE,
  addFact,
  factAddedNotice,
  removeFact,
  saveFact,
} from '../../lib/workspaces/facts';
import { requestScreenshot } from '../../lib/evidence/screenshots';
import {
  addRecipient,
  approveReport,
  commentReport,
  discardReport,
  printReportAgain,
  removeRecipient,
  requestReport,
  resendReport,
  resumeRecipient,
  setSchedule,
  updateRecipient,
} from '../../lib/reports/flows';
import {
  issueViewLink,
  setViewPasscode,
  setViewSections,
  suggestPasscode,
} from '../../lib/reports/view-link';
import { addPrompt, savePromptSettings, setPromptStatus } from '../../lib/workspaces/prompt-flows';
import { isUuid } from '../../lib/workspaces/ids';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { choosePlan, firstPage } from '../../lib/workspaces/plans';
import {
  ignoreName,
  ignoredNotice,
  mergeName,
  mergedNotice,
  productNotice,
  restoreName,
  restoredNotice,
} from '../../lib/workspaces/queue';
import {
  addFix,
  askForBrief,
  editFix,
  putOffSuggestion,
  setFixOwner,
  setFixStatus,
} from '../../lib/sources/fix-flows';
import { askForPageCheck, askForSiteCheck, createFixForPage, markNamesUs } from '../../lib/sources/flows';
import {
  addRival,
  addRivalSite,
  brandRemovedNotice,
  removeBrand,
  removeRivalSite,
  rivalAddedNotice,
  siteAddedNotice,
  siteRemovedNotice,
} from '../../lib/workspaces/rivals';
import { canManageTeam } from '../../lib/workspaces/roles';
import { fileFactsRead, fileNameCheck, fileSiteCheck, readSetupAnswers } from '../../lib/workspaces/setup';
import type {
  AuditStartedState,
  FormState,
  InviteFormState,
  SetupAnswersState,
  SetupFiledState,
  SetupSavedState,
  ViewPasscodeState,
  WorkspaceFormState,
} from './states';

/*
 * Server Actions for the app's pages. Each is a public POST endpoint: it finds the signed-in
 * person and their membership itself, and the database checks every change again with their own
 * session (SP-05). They say what happened in the words of lib/workspaces/messages.
 */

interface Caller {
  readonly user: SessionUser;
  readonly supabase: AppSupabase;
  readonly workspace: WorkspaceSummary;
}

/** The signed-in person and the workspace the form names, if they belong to it. */
async function callerFor(formData: FormData): Promise<Caller | FormState> {
  return callerIn(formData.get('workspaceId'));
}

/** The signed-in person and the workspace named, if they belong to it. */
async function callerIn(workspaceId: unknown): Promise<Caller | FormState> {
  const user = await getSessionUser();
  if (!user) return { error: MESSAGES.sessionExpired };
  if (!isUuid(workspaceId)) return { error: WORKSPACE_MESSAGES.unavailable };
  const supabase = await createClient();
  const workspace = (await fetchMyWorkspaces(supabase, user.id)).find(
    (candidate) => candidate.id === workspaceId.toLowerCase(),
  );
  if (!workspace) return { error: WORKSPACE_MESSAGES.notYours };
  return { user, supabase, workspace };
}

const isCaller = (value: Caller | FormState): value is Caller => 'workspace' in value;

/** Every page of the workspace shows fresh data after a change (the shell shows deletion too). */
function refresh(workspaceId: string): void {
  revalidatePath(`/w/${workspaceId}`, 'layout');
}

// Workspaces -----------------------------------------------------------------------------------------

/** The workspace switcher. */
export async function switchWorkspace(formData: FormData): Promise<void> {
  const user = await getSessionUser();
  if (!user) redirect('/sign-in');
  const workspaceId = formData.get('workspaceId');
  const workspaces = await fetchMyWorkspaces(await createClient(), user.id);
  const workspace = workspaces.find((candidate) => candidate.id === workspaceId);
  if (!workspace) redirect('/');
  await rememberWorkspace(workspace.id);
  redirect(`/w/${workspace.id}`);
}

/** Sign-up's Workspace step, and "Create a workspace" later. */
export async function createWorkspaceAction(
  _previous: WorkspaceFormState,
  formData: FormData,
): Promise<WorkspaceFormState> {
  const input = {
    type: text(formData.get('type')),
    name: text(formData.get('name')),
    country: text(formData.get('country')),
  };
  // What was typed and chosen comes back with any error, so the form shows it again.
  const values = {
    type: input.type.slice(0, 10),
    name: input.name.slice(0, 120),
    country: input.country.slice(0, 2),
  };
  const user = await getSessionUser();
  if (!user) return { error: MESSAGES.sessionExpired, values };
  const result = await createWorkspace(await createClient(), input);
  if (!result.ok)
    return { error: result.error, fields: 'fields' in result ? result.fields : undefined, values };
  await rememberWorkspace(result.workspace.id);
  // Sign-up's Plan step comes next: the trial or a plan (step 07 section 4.1).
  redirect(`/workspaces/${result.workspace.id}/plan`);
}

/** Sign-up's Plan step: the Owner starts the trial or the Free plan; paid plans go on to payment. */
export async function choosePlanAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await choosePlan(
    caller.supabase,
    caller.workspace.id,
    text(formData.get('plan')).slice(0, 32),
  );
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  const { data: plan } = await caller.supabase
    .from('plans')
    .select('kind, tracking, projects_limit, audits_limit')
    .eq('id', result.workspace.plan_id ?? '')
    .maybeSingle();
  redirect(`/w/${caller.workspace.id}${plan ? firstPage(plan) : ''}`);
}

export async function requestDeletionAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await requestDeletion(caller.supabase, caller.workspace.id);
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Deletion is scheduled.' };
}

export async function cancelDeletionAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await cancelDeletion(caller.supabase, caller.workspace.id);
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Deletion is cancelled. The workspace stays.' };
}

/** "Save branding" (F1-13): what reports carry from now on. */
export async function saveBrandingAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  if (!canManageTeam(caller.workspace.role)) return { error: WORKSPACE_MESSAGES.notAdmin };
  const typed = (field: BrandingField) => text(formData.get(field));
  const { branding, problems } = readBranding({
    displayName: typed('displayName'),
    accent: typed('accent'),
    logo: typed('logo'),
    senderName: typed('senderName'),
    replyTo: typed('replyTo'),
    footer: typed('footer'),
    ctaLabel: typed('ctaLabel'),
    ctaUrl: typed('ctaUrl'),
  });
  const [problem] = Object.values(problems);
  if (problem) return { error: problem };
  const result = await saveBranding(caller.supabase, caller.workspace.id, branding);
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Saved.' };
}

// Billing (step 15; F8-09, F8-11 to F8-13) -----------------------------------------------------------
// The Owner's alone, which the database checks. Nothing here charges anybody: the worker opens
// Razorpay's page, and the person pays there.

function answered(caller: Caller, outcome: Outcome): FormState {
  if (!outcome.ok) return { error: outcome.error };
  refresh(caller.workspace.id);
  return { notice: outcome.notice };
}

const boughtIn = (formData: FormData): Bought => ({
  kind: text(formData.get('kind')),
  planId: text(formData.get('planId')).slice(0, 32),
  interval: text(formData.get('interval')),
});

const detailsTyped = (formData: FormData): TypedDetails => ({
  legalName: text(formData.get('legalName')),
  address: text(formData.get('address')),
  state: text(formData.get('state')),
  gstin: text(formData.get('gstin')),
});

/** What a plan card's button does: `pay` asks for a payment page, `save` keeps it for the renewal. */
export async function changePlanAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const bought = boughtIn(formData);
  const { supabase, workspace } = caller;
  return answered(
    caller,
    formData.get('does') === 'save'
      ? await changeAtRenewal(supabase, workspace.id, bought)
      : await askForPage(supabase, workspace.id, bought),
  );
}

/** Sign-up's payment: whom the invoice is made out to, and the payment page for the plan. */
export async function startPaymentAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { supabase, workspace } = caller;
  const outcome = await startPayment(supabase, workspace, detailsTyped(formData), boughtIn(formData));
  revalidatePath(`/workspaces/${workspace.id}`, 'layout');
  return answered(caller, outcome);
}

export async function cancelPlanAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  return answered(
    caller,
    await cancelPlan(caller.supabase, caller.workspace.id, text(formData.get('reason'))),
  );
}

export async function keepPlanAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  return answered(caller, await keepPlan(caller.supabase, caller.workspace.id));
}

/** "Export data", on the billing page and in the cancel dialog (F8-13). */
export async function requestExportAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  return answered(caller, await askForExport(caller.supabase, caller.workspace.id));
}

export async function saveBillingDetailsAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  return answered(caller, await saveDetails(caller.supabase, caller.workspace, detailsTyped(formData)));
}

// The team -----------------------------------------------------------------------------------------

/** What sending invites needs, or why this server cannot send them. */
async function teamContext(caller: Caller): Promise<TeamContext | FormState> {
  const requestHeaders = await headers();
  const origin = emailLinkOrigin(originFrom(requestHeaders));
  if (!origin || !emailTransport()) return { error: WORKSPACE_MESSAGES.emailNotSetUp };
  return {
    supabase: caller.supabase,
    ip: clientIpFrom(requestHeaders),
    origin,
    inviter: { email: caller.user.email, name: caller.user.name },
    workspace: { id: caller.workspace.id, name: caller.workspace.name, status: caller.workspace.status },
  };
}

const RESULT_WORDS: Readonly<Record<InviteResult, string>> = {
  sent: 'Invite sent.',
  resent: 'A new invite link was sent. The old one no longer works.',
  member: 'Already in this workspace.',
  not_emailed: 'The invite was saved but the email did not go out. Use Resend in the list.',
  limited: 'Too many invites for now. Try again in an hour.',
  failed: WORKSPACE_MESSAGES.unavailable,
};

export async function inviteAction(_previous: InviteFormState, formData: FormData): Promise<InviteFormState> {
  // What was typed and chosen comes back with any error, so the dialog shows it again.
  const typed = {
    emails: text(formData.get('emails')).slice(0, 5000),
    role: formData.get('role') === 'admin' ? ('admin' as const) : ('member' as const),
  };
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return { ...caller, ...typed };
  const ctx = await teamContext(caller);
  if (!('origin' in ctx)) return { ...ctx, ...typed };
  const result = await sendInvites(ctx, { emails: typed.emails, role: formData.get('role') });
  if (!result.ok)
    return { error: result.error, fields: 'fields' in result ? result.fields : undefined, ...typed };
  refresh(caller.workspace.id);
  return { outcomes: result.outcomes };
}

export async function resendInviteAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const ctx = await teamContext(caller);
  if (!('origin' in ctx)) return ctx;
  const result = await resendInvite(ctx, formData.get('inviteId'));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return result.result === 'resent'
    ? { notice: RESULT_WORDS.resent }
    : { error: RESULT_WORDS[result.result] };
}

export async function cancelInviteAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await cancelInvite(caller.supabase, caller.workspace.id, formData.get('inviteId'));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Invite cancelled. Its link no longer works.' };
}

export async function changeRoleAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await changeRole(caller.supabase, caller.workspace.id, {
    userId: formData.get('userId'),
    role: formData.get('role'),
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Role changed.' };
}

export async function removeMemberAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await removeMember(caller.supabase, caller.workspace.id, {
    userId: formData.get('userId'),
    selfId: caller.user.id,
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Removed. They lost access straight away.' };
}

/** Accepting an invite from its link; the person must be signed in with the invited address. */
export async function acceptInviteAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const user = await getSessionUser();
  if (!user) return { error: MESSAGES.sessionExpired };
  const result = await acceptInvite(await createClient(), formData.get('token'));
  if (!result.ok) return { error: result.error };
  await rememberWorkspace(result.workspaceId);
  redirect(`/w/${result.workspaceId}`);
}

// Prompts ------------------------------------------------------------------------------------------

/**
 * The Edit prompt dialog: intent and schedule change in place (step 08), then a new text saves the
 * next version, which takes those settings with it (F2-20).
 */
export async function editPromptAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const promptId = formData.get('promptId');
  const settings = formData.has('schedule')
    ? await savePromptSettings(caller.supabase, caller.workspace.id, {
        promptId,
        intent: formData.get('intent'),
        schedule: formData.get('schedule'),
      })
    : null;
  if (settings && !settings.ok) return { error: settings.error };
  if (settings?.changed) refresh(caller.workspace.id);
  const result = await editPromptText(caller.supabase, { promptId, text: formData.get('text') });
  if (!result.ok) return { error: result.error };
  if (!result.changed)
    return {
      notice: settings?.changed ? 'Prompt settings saved.' : 'Nothing to save: the prompt is the same.',
    };
  refresh(caller.workspace.id);
  return {
    notice: `Saved as version ${result.version}${result.branded ? ', a branded prompt' : ''}. Its trend restarts at this edit; the old version stays in its history.`,
  };
}

/** Adds a prompt from the prompt screen (F2-02); branded or not is worked out from the client's names. */
export async function addPromptAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await addPrompt(caller.supabase, caller.workspace.id, {
    projectId: formData.get('projectId'),
    text: formData.get('text'),
    intent: formData.get('intent'),
    language: formData.get('language'),
    country: formData.get('country'),
    schedule: formData.get('schedule'),
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return {
    notice: `Added${result.branded ? ' as a branded prompt, reported apart' : ''}. Its first answers come with the project’s next check.`,
  };
}

/** Pauses or resumes the prompts chosen on the prompt screen; history is kept either way. */
export async function promptStatusAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const status = formData.get('status');
  const result = await setPromptStatus(caller.supabase, caller.workspace.id, {
    promptIds: formData.getAll('promptId'),
    status,
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  const prompts = `${result.changed} ${result.changed === 1 ? 'prompt' : 'prompts'}`;
  return {
    notice:
      status === 'paused'
        ? `${prompts} paused. History is kept; they stop counting from the next check.`
        : `${prompts} resumed from the next check.`,
  };
}

// The client's names (step 08, F2-03) ------------------------------------------------------------
// Each change marks the project's prompts branded or not again, by the prompt editor's rule.

export async function aliasAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const projectId = formData.get('projectId');
  const result =
    formData.get('intent') === 'remove'
      ? await removeName(caller.supabase, caller.workspace.id, {
          projectId,
          aliasId: formData.get('aliasId'),
        })
      : await saveName(caller.supabase, caller.workspace.id, {
          projectId,
          brandId: formData.get('brandId'),
          alias: formData.get('alias'),
          matchCase: formData.get('matchCase'),
          contextWords: formData.get('contextWords'),
        });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: aliasNotice(result) };
}

// Rivals (step 11; F4-07, F4-09) -------------------------------------------------------------------
// A rival's website is checked by the worker first, through guided setup's own requests below.

/** Adds a rival with the names that count as it. */
export async function addRivalAction(
  workspaceId: string,
  projectId: string,
  draft: unknown,
): Promise<FormState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await addRival(caller.supabase, caller.workspace.id, projectId, draft);
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: rivalAddedNotice(result.name) };
}

/** Gives a rival a website that passed its check. */
export async function addRivalSiteAction(
  workspaceId: string,
  brandId: string,
  requestId: string,
): Promise<FormState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await addRivalSite(caller.supabase, { brandId, requestId });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: siteAddedNotice };
}

export async function removeRivalSiteAction(workspaceId: string, siteId: string): Promise<FormState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await removeRivalSite(caller.supabase, caller.workspace.id, { siteId });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: siteRemovedNotice(result.domain) };
}

/** Stops tracking a rival, or a product kept apart from any brand. */
export async function removeBrandAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await removeBrand(caller.supabase, caller.workspace.id, {
    projectId: formData.get('projectId'),
    brandId: formData.get('brandId'),
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: brandRemovedNotice(result) };
}

// The new-brand queue (step 11; F4-07, F4-08) --------------------------------------------------------
// Adding a name as a rival is addRivalAction above. Each decision holds for past answers too.

/** Makes a name another one of a brand's, or a product kept apart from it. */
export async function mergeNameAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const input = {
    projectId: formData.get('projectId'),
    brandId: formData.get('brandId'),
    name: formData.get('name'),
  };
  if (formData.get('as') === 'product') {
    const result = await addProduct(caller.supabase, caller.workspace.id, input);
    if (!result.ok) return { error: result.error };
    refresh(caller.workspace.id);
    return { notice: productNotice(result) };
  }
  const result = await mergeName(caller.supabase, caller.workspace.id, input);
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: mergedNotice(result) };
}

export async function ignoreNameAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await ignoreName(caller.supabase, caller.workspace.id, {
    projectId: formData.get('projectId'),
    name: formData.get('name'),
    reason: formData.get('reason'),
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: ignoredNotice(result) };
}

/** Takes a name off the project's ignore list. */
export async function restoreNameAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await restoreName(caller.supabase, caller.workspace.id, {
    projectId: formData.get('projectId'),
    ignoredId: formData.get('ignoredId'),
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: restoredNotice(result.name) };
}

// Domain labels (step 09, F3-14) -------------------------------------------------------------------
// A label changes how a cited domain counts for the project; step 05 classifies the past answers
// again and step 06 recomputes their weeks.

export async function domainLabelAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const projectId = formData.get('projectId');
  const result =
    formData.get('intent') === 'remove'
      ? await removeDomainLabel(caller.supabase, caller.workspace.id, {
          projectId,
          labelId: formData.get('labelId'),
        })
      : await setDomainLabel(caller.supabase, caller.workspace.id, {
          projectId,
          domain: formData.get('domain'),
          choice: formData.get('label'),
        });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: labelNotice(result) };
}

// Source gaps (step 12) ----------------------------------------------------------------------------
// Each card's buttons share one form: `intent` says which was pressed.

export async function sourcePageAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { supabase, workspace } = caller;
  const pageId = formData.get('pageId');
  const [result, notice] = await (async () => {
    switch (formData.get('intent')) {
      case 'fix':
        return [
          await createFixForPage(
            supabase,
            workspace.id,
            { projectId: formData.get('projectId'), pageId },
            new Date(),
          ),
          'Fix created. Its brief is being written; both are in the fix list.',
        ] as const;
      case 'names_us':
        return [await markNamesUs(supabase, pageId, true), 'Marked. The page left the list.'] as const;
      case 'undo':
        return [await markNamesUs(supabase, pageId, false), 'Taken back. The page is read again.'] as const;
      case 'check':
        return [await askForPageCheck(supabase, pageId), 'Asked. The page is read again now.'] as const;
      default:
        return [{ ok: false, error: WORKSPACE_MESSAGES.unavailable }, ''] as const;
    }
  })();
  if (!result.ok) return { error: result.error };
  refresh(workspace.id);
  return { notice };
}

export async function siteCheckAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await askForSiteCheck(caller.supabase, formData.get('projectId'));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Asked. The site is read again now.' };
}

// The fix list (step 12) ----------------------------------------------------------------------------

/** "Add a fix" and "Edit fix" are one form; only the second names a fix. */
export async function fixSaveAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { supabase, workspace } = caller;
  const field = (name: string) => formData.get(name);
  const form = {
    title: field('title'),
    page: field('page'),
    dueOn: field('dueOn'),
    notes: field('notes'),
    ownerRole: field('ownerRole'),
    ownerId: field('ownerId'),
    promptIds: formData.getAll('promptId'),
    engines: formData.getAll('engine'),
  };
  const fixId = field('fixId');
  const result =
    fixId === null
      ? await addFix(supabase, { ...form, projectId: field('projectId'), type: field('type') })
      : await editFix(supabase, workspace.id, {
          ...form,
          fixId,
          ownerBefore: { role: field('ownerRoleBefore'), id: field('ownerIdBefore') },
          targetsChanged: field('targetsChanged') === '1',
        });
  if (!result.ok) return { error: result.error };
  refresh(workspace.id);
  return {
    notice:
      fixId === null
        ? 'Fix added. Its brief is being written.'
        : 'Saved. The brief stays as it is until you regenerate it.',
  };
}

export async function fixOwnerAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await setFixOwner(caller.supabase, caller.workspace.id, {
    fixId: formData.get('fixId'),
    owner: formData.get('owner'),
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: result.notice };
}

/** Where a fix stands: the menu in the list, the buttons of its drawer, and "Confirm Won". */
export async function fixStatusAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { supabase, workspace } = caller;
  const fixId = formData.get('fixId');
  const status = formData.get('status');
  if (status === 'later') {
    const result = await putOffSuggestion(supabase, fixId);
    if (!result.ok) return { error: result.error };
    refresh(workspace.id);
    return { notice: 'Kept as Done. It is suggested again if another week of answers says the same.' };
  }
  const result = await setFixStatus(supabase, { fixId, status, note: formData.get('note') }, new Date());
  if (!result.ok) return { error: result.error };
  refresh(workspace.id);
  return { notice: result.notice };
}

export async function fixBriefAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await askForBrief(caller.supabase, formData.get('fixId'));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Asked. The brief is being written.' };
}

// A screenshot of an answer's results page, asked for on its evidence card (step 09 section 4.3).

export async function screenshotAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await requestScreenshot(caller.supabase, caller.workspace.id, {
    projectId: formData.get('projectId'),
    linkId: formData.get('linkId'),
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Screenshot requested' };
}

// Alerts (step 14; F7-05, F7-07) and the facts sheet they rest on (F7-04) -----------------------------------

/** How a project is watched. Each setting is saved as it is changed; `intent` says which one it is. */
export async function alertSettingsAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { supabase, workspace } = caller;
  const projectId = formData.get('projectId');
  const on = formData.get('on') === 'on';
  const result = await (async () => {
    switch (formData.get('intent')) {
      case 'rule':
        return setRule(supabase, projectId, { rule: formData.get('rule'), on });
      case 'recipient':
        return setRecipient(supabase, projectId, { userId: formData.get('userId'), on });
      case 'channel':
        return setChannel(supabase, projectId, { id: formData.get('channel'), name: formData.get('name') });
      case 'quiet-hours':
        return setQuietHours(supabase, projectId, formData.get('from'));
      case 'mute':
        return setMuted(supabase, projectId, on);
      case 'time-zone':
        return setMyTimeZone(supabase, workspace.id, formData.get('timeZone'));
      default:
        return { ok: false, error: WORKSPACE_MESSAGES.unavailable } as const;
    }
  })();
  if (!result.ok) return { error: result.error };
  refresh(workspace.id);
  return { notice: result.notice };
}

/** The project whose settings somebody was on, to bring them back there. */
const projectOf = (formData: FormData): string | null => {
  const id = formData.get('projectId');
  return isUuid(id) ? id.toLowerCase() : null;
};

/** Sends an Owner or an Admin to Slack, to approve our app (F7-06); `/slack/callback` is the way back. */
export async function connectSlackAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  if (!canManageTeam(caller.workspace.role)) return { error: WORKSPACE_MESSAGES.notAdmin };
  const app = slackApp();
  if (!app) return { error: WORKSPACE_MESSAGES.slackNotSetUp };
  const state = await beginAttempt({ workspaceId: caller.workspace.id, projectId: projectOf(formData) });
  redirect(connectUrl(app, originFrom(await headers()), state));
}

/** Gives the workspace's Slack up, here and in Slack (SP-30). */
export async function disconnectSlackAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { id } = caller.workspace;
  const result = await disconnect(caller.supabase, slackApp(), id);
  if (!result.ok) return { error: result.error };
  refresh(id);
  redirect(alertsHref(`/w/${id}`, { tab: 'rules', project: projectOf(formData), slack: result.outcome }));
}

/** The facts sheet: each form says in `intent` what it does. */
export async function factAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { supabase, workspace } = caller;
  const factId = formData.get('factId');
  const value = formData.get('value');
  const [result, notice] = await (async () => {
    switch (formData.get('intent')) {
      case 'add': {
        const added = await addFact(supabase, workspace.id, {
          projectId: formData.get('projectId'),
          field: formData.get('field'),
          value,
        });
        return [added, added.ok ? factAddedNotice(added) : ''] as const;
      }
      case 'save':
        return [await saveFact(supabase, workspace.id, { factId, value }), FACT_CHANGED_NOTICE] as const;
      case 'remove':
        return [await removeFact(supabase, workspace.id, factId), FACT_REMOVED_NOTICE] as const;
      default:
        return [{ ok: false, error: WORKSPACE_MESSAGES.unavailable }, ''] as const;
    }
  })();
  if (!result.ok) return { error: result.error };
  refresh(workspace.id);
  return { notice };
}

// Client reports (step 13 sections 4.3 and 4.5; F6-06, F6-11, F6-14) ------------------------------------

/** A schedule's switch, day and approval, each saved as it is changed. */
export async function reportScheduleAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const enabled = formData.get('enabled') === 'on';
  const result = await setSchedule(caller.supabase, formData.get('projectId'), {
    kind: formData.get('kind'),
    enabled,
    sendOn: formData.get('sendOn'),
    hold: formData.get('hold') === 'on',
  });
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: enabled ? 'Schedule saved.' : 'Saved. No reports go out by themselves.' };
}

/** The recipients' list: each form says in `intent` what it does. */
export async function recipientAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { supabase, workspace } = caller;
  const recipientId = formData.get('recipientId');
  const [result, notice] = await (async () => {
    switch (formData.get('intent')) {
      case 'add': {
        const added = await addRecipient(supabase, formData.get('projectId'), {
          email: formData.get('email'),
          timeZone: text(formData.get('timeZone')),
        });
        return [added, added.ok ? added.notice : ''] as const;
      }
      case 'save':
        return [
          await updateRecipient(supabase, recipientId, {
            name: formData.get('name'),
            note: formData.get('note'),
            timeZone: formData.get('timeZone'),
          }),
          'Recipient saved.',
        ] as const;
      case 'remove':
        return [await removeRecipient(supabase, recipientId), 'Recipient removed.'] as const;
      case 'resume':
        return [
          await resumeRecipient(supabase, recipientId),
          'Reports go to this address again, in every project it is in.',
        ] as const;
      default:
        return [{ ok: false, error: WORKSPACE_MESSAGES.unavailable }, ''] as const;
    }
  })();
  if (!result.ok) return { error: result.error };
  refresh(workspace.id);
  return { notice };
}

/** "Generate now", and "Try again" on a report that could not be made. */
export async function generateReportAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await requestReport(caller.supabase, formData.get('projectId'), formData.get('period'));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Asked for. It waits here for your approval once it is made.' };
}

/** What can be done with one report: each button says in `intent` which. */
export async function reportAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const { supabase, workspace } = caller;
  const reportId = formData.get('reportId');
  const result = await (async () => {
    switch (formData.get('intent')) {
      case 'approve':
        return approveReport(supabase, reportId, new Date());
      case 'resend':
        return resendReport(supabase, reportId);
      case 'discard':
        return { notice: 'Draft discarded.', ...(await discardReport(supabase, reportId)) };
      case 'print':
        return {
          notice: 'Asked for. The PDF is made again now.',
          ...(await printReportAgain(supabase, reportId)),
        };
      default:
        return { ok: false, error: WORKSPACE_MESSAGES.unavailable } as const;
    }
  })();
  if (!result.ok) return { error: result.error };
  refresh(workspace.id);
  return { notice: result.notice };
}

/** The agency's words beside a report's numbers; an empty comment takes the old one away. */
export async function reportCommentAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await commentReport(
    caller.supabase,
    formData.get('reportId'),
    formData.get('place'),
    formData.get('comment'),
  );
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: result.notice };
}

// The live client view (step 13 section 4.7; F6-12) ---------------------------------------------------

/** "Create the link", and "Revoke and issue a new link", which names the one it replaces. */
export async function viewLinkAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const replaces = text(formData.get('replaces'));
  const result = await issueViewLink(caller.supabase, caller.workspace, formData.get('projectId'), replaces);
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: replaces ? 'Old link revoked. New link ready to copy.' : 'Link created.' };
}

/** "Sections shown": every tick, at once. */
export async function viewSectionsAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await setViewSections(caller.supabase, formData.get('linkId'), formData.getAll('section'));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: 'Client view updated.' };
}

/** The passcode's switch and "Choose your own"; the answer is the one place that shows it. */
export async function viewPasscodeAction(
  _previous: ViewPasscodeState,
  formData: FormData,
): Promise<ViewPasscodeState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const use = formData.get('use');
  const result = await setViewPasscode(
    caller.supabase,
    formData.get('linkId'),
    use === 'none' ? null : use === 'ours' ? suggestPasscode() : text(formData.get('passcode')),
  );
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return result.passcode === null
    ? { notice: 'Passcode off.' }
    : { notice: 'Passcode on.', passcode: result.passcode };
}

// Guided project setup (step 07) -------------------------------------------------------------------
// The wizard calls these directly rather than through forms; each checks the caller as above.

/** A domain or rival check (F8-02, F8-03). */
export async function fileSiteCheckAction(
  workspaceId: string,
  kind: 'domain' | 'rival',
  site: string,
): Promise<SetupFiledState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await fileSiteCheck(caller.supabase, caller.workspace.id, { kind, site });
  return result.ok ? { id: result.id } : { error: result.error };
}

/** The check of the names suggested as aliases: Devanagari spellings and everyday words (F8-04). */
export async function fileNameCheckAction(
  workspaceId: string,
  brand: string,
  names: readonly string[],
  category: string | null,
): Promise<SetupFiledState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await fileNameCheck(caller.supabase, caller.workspace.id, { brand, names, category });
  return result.ok ? { id: result.id } : { error: result.error };
}

/** The facts read of the client's site (F8-05). */
export async function fileFactsReadAction(workspaceId: string, site: string): Promise<SetupFiledState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await fileFactsRead(caller.supabase, caller.workspace.id, { site });
  return result.ok ? { id: result.id } : { error: result.error };
}

/** The answers so far to the wizard's requests. */
export async function readSetupAction(
  workspaceId: string,
  ids: readonly string[],
): Promise<SetupAnswersState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await readSetupAnswers(caller.supabase, caller.workspace.id, ids);
  return result.ok ? { answers: result.answers } : { error: result.error };
}

/** "Start tracking": saves the setup as confirmed, in one go, and ties it to the audit it came from. */
export async function saveSetupAction(
  workspaceId: string,
  draft: unknown,
  auditId?: string,
): Promise<SetupSavedState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await startTracking(caller.supabase, caller.workspace.id, draft, auditId);
  if (!result.ok)
    return result.limit ? { error: result.error, limit: result.limit } : { error: result.error };
  refresh(caller.workspace.id);
  return { projectId: result.projectId };
}

// Instant audits (step 10) --------------------------------------------------------------------------

/** Starts an audit of checked domains: at once, or with its questions drafted first (F1-01, F1-02). */
export async function createAuditAction(workspaceId: string, draft: unknown): Promise<AuditStartedState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await createAudit(caller.supabase, caller.workspace.id, draft);
  if (!result.ok) return { error: result.error, limit: result.limit };
  refresh(caller.workspace.id);
  return { auditId: result.auditId, reused: result.reused };
}

/** "Run audit", with the questions as the person left them. */
export async function runAuditAction(
  workspaceId: string,
  auditId: string,
  questions: unknown,
): Promise<AuditStartedState> {
  const caller = await callerIn(workspaceId);
  if (!isCaller(caller)) return caller;
  const result = await runAudit(caller.supabase, caller.workspace.id, auditId, questions);
  if (!result.ok) return { error: result.error, limit: result.limit };
  refresh(caller.workspace.id);
  return { auditId: result.auditId, reused: result.reused };
}

/** "Extend 90 days" on a report's link (F1-13). */
export async function extendLinkAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await extendLink(caller.supabase, text(formData.get('auditId')));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return { notice: `The link now works until ${formatDate(result.until)}.` };
}

/** "Make the PDF", when there is none or printing it failed. */
export async function printAgainAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await printAgain(caller.supabase, text(formData.get('auditId')));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  return {};
}

/** Deletes an audit with its report and link; the list comes next, since the audit's page is gone. */
export async function deleteAuditAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const caller = await callerFor(formData);
  if (!isCaller(caller)) return caller;
  const result = await deleteAudit(caller.supabase, text(formData.get('auditId')));
  if (!result.ok) return { error: result.error };
  refresh(caller.workspace.id);
  redirect(`/w/${caller.workspace.id}/audits`);
}
