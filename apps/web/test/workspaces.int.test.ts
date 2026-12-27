import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SWITCHED_RULES } from '@cq/core';
import { reportTitle } from '@cq/reports';
import { PRODUCT } from '@cq/ui';
import { createServerClient } from '@supabase/ssr';
import { beforeAll, describe, expect, it } from 'vitest';
import { fetchAlertSwitch, setClientAlerts } from '../lib/admin/alerts';
import { fetchAuditLog } from '../lib/admin/audits';
import { addGlobalName, fetchGlobalNames, removeGlobalName } from '../lib/admin/ignored';
import {
  ADMIN_MESSAGES,
  fetchOpsView,
  isPlatformAdmin,
  requestDeadLetterAction,
  resolveAlert,
  resumeSubmissions,
} from '../lib/admin/ops';
import {
  createPilotWorkspace,
  extendWorkspacePlan,
  fetchAdminWorkspaces,
  setWorkspacePlan,
} from '../lib/admin/workspaces';
import {
  setChannel,
  setMuted,
  setMyTimeZone,
  setQuietHours,
  setRecipient,
  setRule,
} from '../lib/alerts/flows';
import {
  fetchAlertRecipients,
  fetchAlertSettings,
  fetchAlertsOn,
  fetchInbox,
  fetchLastJudged,
  fetchLastSent,
  fetchLatestAlert,
  fetchMyTimeZone,
  fetchNotices,
  fetchOpenAlerts,
  fetchOpenCounts,
  fetchSlackConnection,
} from '../lib/alerts/reads';
import { channelsResponse, disconnect, finishConnection } from '../lib/alerts/slack';
import { fetchAudit, fetchAudits, hasAudits } from '../lib/audits/audits';
import { createAudit, deleteAudit, extendLink, printAgain, runAudit, trackAudit } from '../lib/audits/flows';
import { fetchProgress } from '../lib/audits/progress';
import { fetchAuditStart } from '../lib/audits/start';
import { signUp, verifyEmailLink } from '../lib/auth/flows';
import { askForPage, cancelPlan, changeAtRenewal, keepPlan, saveDetails } from '../lib/billing/flows';
import { fetchInvoices } from '../lib/billing/invoices';
import { fetchBilling } from '../lib/billing/read';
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
} from '../lib/reports/flows';
import { liveView, readSharedView } from '../lib/reports/live-view';
import { memberReportPdf } from '../lib/reports/pdf';
import {
  fetchArchive,
  fetchDeliveries,
  fetchMadeReport,
  fetchProjectsOfReports,
  fetchRecipients,
  fetchReportLinks,
  fetchSchedules,
} from '../lib/reports/reads';
import { timeZones } from '../lib/reports/time-zones';
import { fetchViewLink, issueViewLink, setViewPasscode, setViewSections } from '../lib/reports/view-link';
import { personValue } from '../lib/sources/fix-choices';
import {
  addFix,
  askForBrief,
  editFix,
  putOffSuggestion,
  setFixOwner,
  setFixStatus,
} from '../lib/sources/fix-flows';
import { askForPageCheck, askForSiteCheck, createFixForPage, markNamesUs } from '../lib/sources/flows';
import {
  fetchBrief,
  fetchCiting,
  fetchFixTargets,
  fetchFixes,
  fetchFixesOfSources,
  fetchOpenFixes,
  fetchOwnPages,
  fetchPageOfFix,
  fetchPagesOfSite,
  fetchPeople,
  fetchReadPages,
  fetchRequests,
  fetchSiteCheck,
  fetchSites,
  fetchSnapshot,
  fetchUnreadPages,
} from '../lib/sources/reads';
import type { Database } from '../lib/supabase/database';
import type { AppSupabase } from '../lib/supabase/server';
import { fetchMyWorkspaces } from '../lib/workspaces/access';
import { billingResponse, membersResponse } from '../lib/workspaces/api';
import { describeAuditEntry } from '../lib/workspaces/audit';
import { fetchBranding, saveBranding } from '../lib/workspaces/branding';
import { brandingValues, readBranding } from '../lib/workspaces/branding-rules';
import { addFact, fetchFacts, removeFact, saveFact } from '../lib/workspaces/facts';
import {
  acceptInvite,
  cancelDeletion,
  cancelInvite,
  changeRole,
  createWorkspace,
  editPromptText,
  fetchTeam,
  removeMember,
  requestDeletion,
  resendInvite,
  sendInvites,
  type TeamContext,
} from '../lib/workspaces/flows';
import { WORKSPACE_MESSAGES } from '../lib/workspaces/messages';
import { addProduct, clientOf, fetchTrackedBrands, removeName, saveName } from '../lib/workspaces/aliases';
import { fetchProjects, fetchPromptVersions, promptHistories } from '../lib/workspaces/projects';
import { fetchIgnoredNames, ignoreName, mergeName, restoreName } from '../lib/workspaces/queue';
import {
  addRival,
  addRivalSite,
  fetchRivalWebsites,
  productsOf,
  removeBrand,
  removeRivalSite,
  rivalItems,
  topRivals,
} from '../lib/workspaces/rivals';
import {
  fileFactsRead,
  fileNameCheck,
  fileSiteCheck,
  readSetupAnswers,
  saveProjectSetup,
} from '../lib/workspaces/setup';
import {
  fetchCells,
  fetchMetricWeeks,
  fetchProjectBrands,
  fetchRivalChanges,
  fetchRivalSites,
  fetchUpdating,
} from '../lib/tracking/reads';
import { auditRow } from './audits/rows';

/*
 * Workspaces, the team and invites against the local Supabase (`pnpm db:start`; the Supabase CLI in
 * CI): real Auth, the real database with its row-level security, and the local mailbox, where the
 * invite emails land and their links are read back (step 03 sections 4.3 to 4.6; SP-03, SP-04,
 * SP-06, SP-32, SP-33; F2-03, F2-20), and the founders' console of step 04, run by a customer.
 * Every call runs with the person's own session, as the app's pages and Server Actions do.
 */

const rootEnv = fileURLToPath(new URL('../../../.env.local', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
// Invites go to the local mailbox only, whatever .env.local holds: never through Resend.
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FROM;
delete process.env.APP_URL;

const SUPABASE_URL = process.env.SUPABASE_URL?.trim() || 'http://127.0.0.1:24321';
const ANON_KEY = process.env.SUPABASE_ANON_KEY?.trim() ?? '';
const MAILBOX = 'http://127.0.0.1:24324';
/** config.toml's site_url, where email links point. */
const SITE = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';

if (!['127.0.0.1', 'localhost'].includes(new URL(SUPABASE_URL).hostname)) {
  throw new Error(
    'SUPABASE_URL does not point at this machine: these tests create accounts, so they run locally only.',
  );
}
if (!ANON_KEY) {
  throw new Error(
    'Set SUPABASE_ANON_KEY in .env.local: `pnpm db:status` prints the local value as ANON_KEY.',
  );
}

/** A browser: a server client over its own cookie jar, as the app makes for each request. */
function browser(): AppSupabase {
  const jar = new Map<string, string>();
  return createServerClient<Database>(SUPABASE_URL, ANON_KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (toSet) => {
        for (const { name, value, options } of toSet) {
          if (value === '' || options.maxAge === 0) jar.delete(name);
          else jar.set(name, value);
        }
      },
    },
  });
}

let visits = 0;
/** TEST-NET-3 addresses, apart from the sign-in tests' ones, so no per-IP limit is shared. */
const nextIp = () => `203.0.113.${(visits += 1)}`;

interface Mail {
  readonly ID: string;
  readonly Text: string;
  readonly HTML: string;
}

/** The newest email to `to` with this subject, skipping the ids in `skip`. */
async function mail(to: string, subject: string, skip: readonly string[] = []): Promise<Mail> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const list = (await (await fetch(`${MAILBOX}/api/v1/messages?limit=200`)).json()) as {
      messages: { ID: string; Subject: string; To: { Address: string }[] }[];
    };
    const found = list.messages.find(
      (message) =>
        !skip.includes(message.ID) &&
        message.Subject === subject &&
        message.To.some((recipient) => recipient.Address.toLowerCase() === to),
    );
    if (found) return (await (await fetch(`${MAILBOX}/api/v1/message/${found.ID}`)).json()) as Mail;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No email "${subject}" reached ${to}`);
}

/** The invite link's token, read from the email as the invited person would. */
async function inviteToken(to: string, subject: string, skip: readonly string[] = []) {
  const message = await mail(to, subject, skip);
  const token = new RegExp(`${SITE}/invite/([A-Za-z0-9_-]{43})`).exec(message.Text)?.[1];
  if (!token) throw new Error(`The invite email to ${to} has no invite link`);
  expect(message.HTML).toContain(`${SITE}/invite/${token}`);
  return { token, id: message.ID };
}

interface Person {
  readonly email: string;
  readonly name: string;
  readonly id: string;
  readonly supabase: AppSupabase;
}

/**
 * A confirmed account, made through the sign-up form and its email link, signed in. Each person
 * gets an email domain of their own, since a domain has one free workspace (F8-17), unless they
 * share a colleague's.
 */
async function person(label: string, name: string, domain?: string): Promise<Person> {
  const email = `${label}-${randomUUID().slice(0, 8)}@${domain ?? `${randomUUID().slice(0, 8)}.web-test.example`}`;
  const signedUp = await signUp(
    { supabase: browser(), ip: nextIp(), origin: SITE },
    { name, email, password: PASSWORD, consent: 'yes' },
  );
  expect(signedUp).toMatchObject({ ok: true });
  const href = /href="([^"]+)"/.exec((await mail(email, 'Confirm your email address')).HTML)?.[1];
  const link = new URL((href ?? '').replaceAll('&amp;', '&'));
  const supabase = browser();
  const confirmed = await verifyEmailLink(supabase, {
    tokenHash: link.searchParams.get('token_hash'),
    type: link.searchParams.get('type'),
  });
  expect(confirmed).toMatchObject({ ok: true });
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub) throw new Error(`${email} is not signed in`);
  return { email, name, id: data.claims.sub, supabase };
}

type Workspace = { readonly id: string; readonly name: string; readonly status: string };

function team(inviter: Person, workspace: Workspace): TeamContext {
  return {
    supabase: inviter.supabase,
    ip: nextIp(),
    origin: SITE,
    inviter: { email: inviter.email, name: inviter.name },
    workspace,
  };
}

/** For setting up rows the app's screens do not write yet (projects arrive with guided setup). */
type Untyped = {
  from(table: string): {
    insert(row: Record<string, unknown>): {
      select(columns: string): {
        single(): PromiseLike<{
          data: { id: string } | null;
          error: { message: string; hint?: string } | null;
        }>;
      };
    };
  };
};
const untyped = (supabase: AppSupabase) => supabase as unknown as Untyped;

async function json(response: Response) {
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('workspaces, the team and invites against the local Supabase (step 03 sections 4.3 to 4.6)', () => {
  let owner: Person;
  let admin: Person;
  let member: Person;
  let brandOwner: Person;
  let workspace: Workspace;
  let subject: string;

  beforeAll(async () => {
    [owner, admin, member, brandOwner] = await Promise.all([
      person('owner', 'Priya Shah'),
      person('admin', 'Arjun Mehta'),
      person('member', 'Sana Iqbal'),
      person('brand', 'Tom Hale'),
    ]);
  }, 120_000);

  it('creates an agency workspace whose creator is its Owner, seen by no one else (SP-03, SP-05)', async () => {
    const created = await createWorkspace(owner.supabase, {
      type: 'agency',
      name: ' Test  Agency ',
      country: 'in',
    });
    if (!created.ok) throw new Error(created.error);
    workspace = { id: created.workspace.id, name: created.workspace.name, status: created.workspace.status };
    subject = `${owner.name} invited you to ${workspace.name} on ${PRODUCT.name}`;
    expect(created.workspace).toMatchObject({ type: 'agency', name: 'Test Agency', billing_country: 'IN' });

    expect(await fetchMyWorkspaces(owner.supabase, owner.id)).toEqual([
      expect.objectContaining({ id: workspace.id, role: 'owner', type: 'agency', status: 'active' }),
    ]);
    expect(await fetchMyWorkspaces(member.supabase, member.id)).toEqual([]);

    // Nothing can be added until the Owner chooses a plan; then the trial runs for 14 days (step 07).
    const early = await untyped(owner.supabase)
      .from('projects')
      .insert({ workspace_id: workspace.id, brand_name: 'Too early', market: 'IN', language: 'en' })
      .select('id')
      .single();
    expect(early.error?.hint).toBe('no_plan');
    const chosen = await owner.supabase.rpc('choose_plan', {
      p_workspace_id: workspace.id,
      p_plan_id: 'trial',
    });
    expect(chosen.error).toBeNull();
    expect(chosen.data).toMatchObject({ id: workspace.id, plan_id: 'trial' });
    const { plan_started_at: started, plan_ends_at: ends } = chosen.data!;
    expect(Date.parse(ends!) - Date.parse(started!)).toBe(14 * 86_400_000);
  });

  it('gives a brand workspace exactly one project', async () => {
    const created = await createWorkspace(brandOwner.supabase, {
      type: 'brand',
      name: 'Acme',
      country: 'GB',
    });
    if (!created.ok) throw new Error(created.error);
    const plan = await brandOwner.supabase.rpc('choose_plan', {
      p_workspace_id: created.workspace.id,
      p_plan_id: 'trial',
    });
    expect(plan.error).toBeNull();
    const project = { workspace_id: created.workspace.id, market: 'UK', language: 'en', status: 'active' };
    const first = await untyped(brandOwner.supabase)
      .from('projects')
      .insert({ ...project, brand_name: 'Acme' })
      .select('id')
      .single();
    expect(first.error).toBeNull();
    const second = await untyped(brandOwner.supabase)
      .from('projects')
      .insert({ ...project, brand_name: 'Acme Two' })
      .select('id')
      .single();
    expect(second.error?.hint).toBe('brand_workspace_has_project');
    expect((await fetchProjects(brandOwner.supabase, created.workspace.id)).map((p) => p.name)).toEqual([
      'Acme',
    ]);
  });

  it('gives an email domain one free workspace, and shows each workspace its own plan (F8-17, F8-20)', async () => {
    const second = await createWorkspace(owner.supabase, {
      type: 'agency',
      name: 'Second Agency',
      country: 'IN',
    });
    if (!second.ok) throw new Error(second.error);
    const again = await owner.supabase.rpc('choose_plan', {
      p_workspace_id: second.workspace.id,
      p_plan_id: 'trial',
    });
    expect(again.error?.hint).toBe('free_workspace_taken');
    const paid = await owner.supabase.rpc('choose_plan', {
      p_workspace_id: second.workspace.id,
      p_plan_id: 'starter',
    });
    expect(paid.error?.hint).toBe('payment_required');

    // The plans are data, readable without a session for /pricing.
    const anonymous = browser();
    const { data: plans } = await anonymous.from('plans').select('id, price_inr_minor').order('sort');
    expect(plans).toEqual([
      { id: 'free', price_inr_minor: 0 },
      { id: 'brand', price_inr_minor: 299_900 },
      { id: 'starter', price_inr_minor: 999_900 },
      { id: 'growth', price_inr_minor: 2_499_900 },
      { id: 'scale', price_inr_minor: null },
      { id: 'trial', price_inr_minor: 0 },
    ]);

    const usage = await owner.supabase.rpc('plan_usage', { p_workspace_id: workspace.id });
    expect(usage.error).toBeNull();
    expect(usage.data).toEqual([
      expect.objectContaining({ plan_id: 'trial', projects_limit: 1, projects_used: 0, audits_limit: 1 }),
    ]);
    const outsider = await member.supabase.rpc('plan_usage', { p_workspace_id: workspace.id });
    expect(outsider.error?.hint).toBe('not_member');
  });

  it('invites by email, and the link lets only the invited address join, once (SP-06)', async () => {
    expect(await sendInvites(team(owner, workspace), { emails: admin.email, role: 'admin' })).toEqual({
      ok: true,
      outcomes: [{ email: admin.email, result: 'sent' }],
    });
    expect(
      await sendInvites(team(owner, workspace), { emails: member.email.toUpperCase(), role: 'member' }),
    ).toEqual({
      ok: true,
      outcomes: [{ email: member.email, result: 'sent' }],
    });
    const forAdmin = await inviteToken(admin.email, subject);
    const forMember = await inviteToken(member.email, subject);

    expect(await acceptInvite(member.supabase, forAdmin.token)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteWrongEmail,
    });
    expect(await acceptInvite(admin.supabase, forAdmin.token)).toEqual({
      ok: true,
      workspaceId: workspace.id,
    });
    expect(await acceptInvite(admin.supabase, forAdmin.token)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteUsed,
    });
    expect(await acceptInvite(member.supabase, forMember.token)).toEqual({
      ok: true,
      workspaceId: workspace.id,
    });

    expect(await fetchMyWorkspaces(admin.supabase, admin.id)).toEqual([
      expect.objectContaining({ id: workspace.id, role: 'admin' }),
    ]);
    expect(await fetchMyWorkspaces(member.supabase, member.id)).toEqual([
      expect.objectContaining({ id: workspace.id, role: 'member' }),
    ]);
  });

  it('replaces a link when an invite is sent again, and a cancelled invite stops working', async () => {
    const late = `late-${randomUUID().slice(0, 8)}@web-test.example`;
    expect(await sendInvites(team(admin, workspace), { emails: late, role: 'member' })).toMatchObject({
      outcomes: [{ result: 'sent' }],
    });
    const lateSubject = `${admin.name} invited you to ${workspace.name} on ${PRODUCT.name}`;
    const first = await inviteToken(late, lateSubject);
    expect(await sendInvites(team(admin, workspace), { emails: late, role: 'member' })).toMatchObject({
      outcomes: [{ result: 'resent' }],
    });
    const second = await inviteToken(late, lateSubject, [first.id]);
    expect(second.token).not.toBe(first.token);
    // The old link no longer matches any invite.
    expect(await acceptInvite(admin.supabase, first.token)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteInvalid,
    });

    const current = await fetchTeam(owner.supabase, workspace.id);
    if (!current.ok) throw new Error(current.error);
    const pending = current.team.invites.filter((invite) => invite.email === late);
    expect(pending).toHaveLength(1);
    expect(await cancelInvite(owner.supabase, workspace.id, pending[0]!.id)).toEqual({ ok: true });
    expect(await acceptInvite(admin.supabase, second.token)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteInvalid,
    });
    expect(await resendInvite(team(owner, workspace), pending[0]!.id)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.inviteNotPending,
    });
  });

  it('answers the Team and Billing API by role: 401, 404, 403 and 200 (testing instruction 3)', async () => {
    const signedOut = { supabase: browser(), userId: null };
    expect((await membersResponse(signedOut, workspace.id)).status).toBe(401);
    expect((await billingResponse(signedOut, workspace.id)).status).toBe(401);

    const asOwner = { supabase: owner.supabase, userId: owner.id };
    const asAdmin = { supabase: admin.supabase, userId: admin.id };
    const asMember = { supabase: member.supabase, userId: member.id };

    const people = await json(await membersResponse(asOwner, workspace.id));
    expect(people.status).toBe(200);
    expect(people.body.members).toEqual([
      expect.objectContaining({ user_id: owner.id, email: owner.email, name: owner.name, role: 'owner' }),
      expect.objectContaining({ user_id: admin.id, role: 'admin' }),
      expect.objectContaining({ user_id: member.id, role: 'member' }),
    ]);
    expect(people.body.invites).toEqual([]);
    expect((await membersResponse(asAdmin, workspace.id)).status).toBe(200);
    expect((await membersResponse(asMember, workspace.id)).status).toBe(403);

    expect(await json(await billingResponse(asOwner, workspace.id))).toMatchObject({
      status: 200,
      // The Owner started the trial before these tests (step 07).
      body: { billing_country: 'IN', plan: 'trial', status: 'active' },
    });
    expect((await billingResponse(asAdmin, workspace.id)).status).toBe(403);
    expect((await billingResponse(asMember, workspace.id)).status).toBe(403);

    expect((await membersResponse(asOwner, randomUUID())).status).toBe(404);
  });

  it('shows its billing to the Owner alone, who says whom the invoices are for (F8-09, F8-13, SP-05)', async () => {
    const before = await fetchBilling(owner.supabase, workspace.id);
    expect(before).toMatchObject({
      subscription: { workspace_id: workspace.id, plan_id: 'trial', status: 'trialing', price_minor: null },
      // Nobody can pay before the founders open payment.
      offer: { currency: 'INR', payments_open: false },
      details: null,
      checkouts: [],
    });
    expect(await fetchInvoices(owner.supabase, workspace.id)).toEqual([]);
    expect(before.prices).toContainEqual({
      plan_id: 'starter',
      currency: 'INR',
      interval: 'year',
      founding: false,
      amount_minor: 9_999_000,
    });

    const place = { id: workspace.id, billingCountry: 'IN' };
    const typed = { legalName: 'Test  Agency LLP', address: '4 Prabhat Road, Pune', state: '27' };
    expect(await saveDetails(owner.supabase, place, { ...typed, gstin: '27aakfn4821m1zv' })).toMatchObject({
      ok: true,
    });
    expect((await fetchBilling(owner.supabase, workspace.id)).details).toMatchObject({
      legal_name: 'Test Agency LLP',
      address: '4 Prabhat Road, Pune',
      state: '27',
      gstin: '27AAKFN4821M1ZV',
      gstin_status: 'unchecked',
    });

    const starter = { kind: 'subscribe', planId: 'starter', interval: 'month' };
    const notPaying = { ok: false, error: WORKSPACE_MESSAGES.subscriptionNotActive };
    expect(await askForPage(owner.supabase, workspace.id, starter)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.paymentsClosed,
    });
    expect(await changeAtRenewal(owner.supabase, workspace.id, starter)).toEqual(notPaying);
    expect(await cancelPlan(owner.supabase, workspace.id, 'Too expensive')).toEqual(notPaying);
    expect(await keepPlan(owner.supabase, workspace.id)).toEqual(notPaying);

    // An Admin runs the workspace, not its billing (FD-15).
    const notOwner = { ok: false, error: WORKSPACE_MESSAGES.notOwner };
    await expect(fetchBilling(admin.supabase, workspace.id)).rejects.toThrow('Only the workspace Owner');
    expect((await admin.supabase.from('billing_details').select('legal_name')).data).toEqual([]);
    expect(await saveDetails(admin.supabase, place, { ...typed, gstin: '' })).toEqual(notOwner);
    expect(await askForPage(admin.supabase, workspace.id, starter)).toEqual(notOwner);
    expect(await cancelPlan(admin.supabase, workspace.id, '')).toEqual(notOwner);
  });

  it('lets Owners and Admins set roles and remove people, never the Owner; Members neither (SP-04)', async () => {
    expect(await changeRole(member.supabase, workspace.id, { userId: admin.id, role: 'member' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.memberNotFound,
    });
    expect(
      await sendInvites(team(member, workspace), { emails: 'x@web-test.example', role: 'member' }),
    ).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notAdmin,
    });
    expect(await changeRole(admin.supabase, workspace.id, { userId: owner.id, role: 'member' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.memberNotFound,
    });
    expect(await removeMember(admin.supabase, workspace.id, { userId: owner.id, selfId: admin.id })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.memberNotFound,
    });
    expect(await removeMember(admin.supabase, workspace.id, { userId: admin.id, selfId: admin.id })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.removeSelf,
    });

    expect(await changeRole(admin.supabase, workspace.id, { userId: member.id, role: 'admin' })).toEqual({
      ok: true,
    });
    expect((await fetchMyWorkspaces(member.supabase, member.id))[0]?.role).toBe('admin');
    expect(await changeRole(owner.supabase, workspace.id, { userId: member.id, role: 'member' })).toEqual({
      ok: true,
    });

    expect(await removeMember(owner.supabase, workspace.id, { userId: member.id, selfId: owner.id })).toEqual(
      { ok: true },
    );
    expect(await fetchMyWorkspaces(member.supabase, member.id)).toEqual([]);
    expect(
      (await membersResponse({ supabase: member.supabase, userId: member.id }, workspace.id)).status,
    ).toBe(404);
  });

  it('schedules deletion 30 days ahead for the Owner only, and lets the Owner cancel it (SP-33, S03-05)', async () => {
    expect(await requestDeletion(admin.supabase, workspace.id)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notOwner,
    });
    const scheduled = await requestDeletion(owner.supabase, workspace.id);
    if (!scheduled.ok) throw new Error(scheduled.error);
    const days = (Date.parse(scheduled.scheduledFor) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    // Everyone in the workspace sees it scheduled (the banner on every page).
    expect((await fetchMyWorkspaces(admin.supabase, admin.id))[0]).toMatchObject({
      status: 'deletion_scheduled',
      deletionScheduledFor: scheduled.scheduledFor,
    });
    expect(await requestDeletion(owner.supabase, workspace.id)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.deletionAlreadyScheduled,
    });

    expect(await cancelDeletion(admin.supabase, workspace.id)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notOwner,
    });
    expect(await cancelDeletion(owner.supabase, workspace.id)).toEqual({ ok: true });
    expect(
      (await fetchMyWorkspaces(owner.supabase, owner.id)).find((w) => w.id === workspace.id)?.status,
    ).toBe('active');
  });

  it('keeps an audit log that Owners and Admins read in words, and nobody else (SP-32)', async () => {
    const read = (as: Person) =>
      as.supabase
        .from('audit_log')
        .select('id, actor_id, action, entity_id, details, created_at')
        .eq('workspace_id', workspace.id)
        .order('id');
    const { data: log, error } = await read(owner);
    expect(error).toBeNull();
    const actions = (log ?? []).map((entry) => entry.action);
    // Creating a workspace adds its Owner, then logs the creation, as packages/db's tests pin.
    expect(actions.slice(0, 2)).toEqual(['member.added', 'workspace.created']);
    for (const action of [
      'member.added',
      'invite.sent',
      'invite.accepted',
      'invite.resent',
      'invite.cancelled',
      'member.role_changed',
      'member.removed',
      'workspace.deletion_requested',
      'workspace.deletion_cancelled',
      'plan.chosen',
    ]) {
      expect(actions, action).toContain(action);
    }
    expect((await read(admin)).data).toHaveLength(actions.length);
    expect((await read(member)).data).toEqual([]);

    const names = new Map([
      [owner.id, owner.name],
      [admin.id, admin.name],
      [member.id, member.name],
    ]);
    const words = (log ?? []).map((entry) => describeAuditEntry(entry, names));
    expect(words).toContain(`${owner.name} created the workspace`);
    expect(words).toContain(`${admin.name} joined as Admin`);
    expect(words).toContain(`${owner.name} removed ${member.name}`);
    expect(words).toContainEqual(
      expect.stringMatching(new RegExp(`^${owner.name} started the 14-day trial, ending `)),
    );
  });

  it('saves an edited prompt as a new version, branded when it names the client (F2-03, F2-20)', async () => {
    const project = await untyped(owner.supabase)
      .from('projects')
      .insert({
        workspace_id: workspace.id,
        brand_name: 'Corvana',
        market: 'IN',
        language: 'en',
        status: 'active',
      })
      .select('id')
      .single();
    const projectId = project.data!.id;
    await untyped(owner.supabase)
      .from('brands')
      .insert({ workspace_id: workspace.id, project_id: projectId, name: 'Corvana', role: 'client' })
      .select('id')
      .single();
    const prompt = await untyped(owner.supabase)
      .from('prompts')
      .insert({
        workspace_id: workspace.id,
        project_id: projectId,
        text: 'Best CRM for small teams in India',
        intent: 'discovery',
        language: 'en',
        country: 'IN',
        schedule: 'weekly',
        status: 'active',
        is_branded: false,
      })
      .select('id')
      .single();
    const promptId = prompt.data!.id;

    expect(
      await editPromptText(admin.supabase, { promptId, text: 'Is Corvana worth it for small teams?' }),
    ).toEqual({
      ok: true,
      version: 2,
      branded: true,
      changed: true,
    });
    const histories = promptHistories(await fetchPromptVersions(owner.supabase, projectId));
    expect(histories).toHaveLength(1);
    expect(histories[0]?.id).toBe(promptId);
    expect(histories[0]?.current).toMatchObject({
      version: 2,
      is_branded: true,
      text: 'Is Corvana worth it for small teams?',
    });
    expect(histories[0]?.versions.map((version) => [version.version, version.text])).toEqual([
      [2, 'Is Corvana worth it for small teams?'],
      [1, 'Best CRM for small teams in India'],
    ]);
    expect(await editPromptText(admin.supabase, { promptId, text: 'Another try' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.promptSuperseded,
    });
    // A former member cannot see or edit it.
    expect(
      await editPromptText(member.supabase, { promptId: histories[0]!.current.id, text: 'Mine now' }),
    ).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.promptNotFound,
    });
    expect((await fetchProjects(owner.supabase, workspace.id)).map((p) => [p.name, p.activePrompts])).toEqual(
      [['Corvana', 1]],
    );
  });

  it('re-marks the project’s prompts when an alias is added or removed (F2-03, step 08)', async () => {
    const [project] = await fetchProjects(owner.supabase, workspace.id);
    const projectId = project!.id;
    const prompt = await untyped(owner.supabase)
      .from('prompts')
      .insert({
        workspace_id: workspace.id,
        project_id: projectId,
        text: 'Is Halvex One worth it for a small team?',
        intent: 'discovery',
        language: 'en',
        country: 'IN',
        schedule: 'weekly',
        status: 'active',
        is_branded: false,
      })
      .select('id')
      .single();
    const promptId = prompt.data!.id;
    const marked = async () =>
      (await fetchPromptVersions(owner.supabase, projectId)).find((row) => row.id === promptId)?.is_branded;

    const client = clientOf(await fetchTrackedBrands(owner.supabase, workspace.id, projectId))!;
    const add = (person: Person, alias: string, rules: { matchCase?: string; contextWords?: string } = {}) =>
      saveName(person.supabase, workspace.id, {
        projectId,
        brandId: client.id,
        alias,
        matchCase: null,
        ...rules,
      });
    expect(await add(admin, '  Halvex   One ')).toMatchObject({
      ok: true,
      change: 'added',
      alias: 'Halvex One',
      branded: 1,
      unbranded: 0,
    });
    expect(await marked()).toBe(true);
    const names = async () =>
      clientOf(await fetchTrackedBrands(owner.supabase, workspace.id, projectId))!.aliases.map((alias) => [
        alias.alias,
        alias.script,
        alias.match_case,
        alias.context_words,
      ]);
    expect(await names()).toEqual([['Halvex One', 'latin', false, []]]);
    // The brand's own name is refused, and an alias it has is not added twice.
    expect(await add(admin, 'CORVANA')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasTaken });
    expect(await add(admin, 'Halvex One')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.aliasTaken });
    // Its rules change in place (F4-12): counted only near a word that says what it is.
    expect(await add(admin, 'Halvex One', { matchCase: 'on', contextWords: 'CRM, sales' })).toMatchObject({
      ok: true,
      change: 'changed',
    });
    expect(await names()).toEqual([['Halvex One', 'latin', true, ['crm', 'sales']]]);
    // Someone outside the workspace learns nothing.
    expect(await add(member, 'Mine')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });

    const aliasId = clientOf(await fetchTrackedBrands(owner.supabase, workspace.id, projectId))!.aliases[0]!
      .id;
    expect(await removeName(admin.supabase, workspace.id, { projectId, aliasId })).toMatchObject({
      ok: true,
      change: 'removed',
      alias: 'Halvex One',
      branded: 0,
      unbranded: 1,
    });
    expect(await marked()).toBe(false);
    expect(await removeName(admin.supabase, workspace.id, { projectId, aliasId })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.aliasNotFound,
    });

    // Both re-markings are in the audit log, by the Admin who changed the aliases.
    const { data: audit } = await owner.supabase
      .from('audit_log')
      .select('action, actor_id, entity_id')
      .eq('workspace_id', workspace.id)
      .eq('entity', 'prompt')
      .order('id');
    expect(audit).toEqual([
      { action: 'prompt.marked_branded', actor_id: admin.id, entity_id: promptId },
      { action: 'prompt.marked_not_branded', actor_id: admin.id, entity_id: promptId },
    ]);
  });

  it('reads what the Competitors page shows, as a member and never from outside (F4-05, F4-09, SP-05)', async () => {
    const [project] = await fetchProjects(owner.supabase, workspace.id);
    const projectId = project!.id;
    const rival = await untyped(owner.supabase)
      .from('brands')
      .insert({ workspace_id: workspace.id, project_id: projectId, name: 'PipeLoop', role: 'rival' })
      .select('id')
      .single();
    const rivalId = rival.data!.id;
    const site = await untyped(owner.supabase)
      .from('rival_domains')
      .insert({ workspace_id: workspace.id, brand_id: rivalId, domain: 'pipeloop.example' })
      .select('id')
      .single();
    expect(site.error).toBeNull();

    const read = async (supabase: AppSupabase) => ({
      brands: (await fetchProjectBrands(supabase, projectId)).map(({ name, role }) => [name, role]),
      sites: await fetchRivalSites(supabase, [rivalId]),
      changes: await fetchRivalChanges(supabase, projectId),
      cells: await fetchCells(supabase, projectId, '2026-11-30'),
      weeks: await fetchMetricWeeks(supabase, projectId, rivalId),
    });
    expect(await read(admin.supabase)).toEqual({
      brands: [
        ['Corvana', 'client'],
        ['PipeLoop', 'rival'],
      ],
      sites: new Map([[rivalId, ['pipeloop.example']]]),
      // Nothing is checked yet: there is no history a new rival could change (S11-12), and the numbers
      // are the metrics job's alone to write.
      changes: [],
      cells: [],
      weeks: [],
    });
    expect(await read(member.supabase)).toEqual({
      brands: [],
      sites: new Map(),
      changes: [],
      cells: [],
      weeks: [],
    });
  });
});

describe('a project’s rivals after setup (step 11; F4-07, F4-09, F4-12)', () => {
  let priya: Person;
  let outsider: Person;
  let workspaceId: string;
  let projectId: string;

  beforeAll(async () => {
    priya = await person('rivals', 'Priya Shah');
    outsider = await person('rivals-outsider', 'Sam Outside');
    const created = await createWorkspace(priya.supabase, {
      type: 'agency',
      name: 'Rivals Agency',
      country: 'IN',
    });
    if (!created.ok) throw new Error('Could not create the workspace');
    workspaceId = created.workspace.id;
    const chosen = await priya.supabase.rpc('choose_plan', {
      p_workspace_id: workspaceId,
      p_plan_id: 'trial',
    });
    expect(chosen.error).toBeNull();
    const project = await untyped(priya.supabase)
      .from('projects')
      .insert({
        workspace_id: workspaceId,
        brand_name: 'Corvana',
        market: 'IN',
        language: 'en',
        status: 'active',
      })
      .select('id')
      .single();
    expect(project.error).toBeNull();
    projectId = project.data!.id;
    const client = await untyped(priya.supabase)
      .from('brands')
      .insert({ workspace_id: workspaceId, project_id: projectId, name: 'Corvana', role: 'client' })
      .select('id')
      .single();
    expect(client.error).toBeNull();
  }, 60_000);

  const brands = (who: Person = priya) => fetchTrackedBrands(who.supabase, workspaceId, projectId);
  const add = (name: string, aliases: unknown[] = [], who: Person = priya) =>
    addRival(who.supabase, workspaceId, projectId, { name, requestId: null, aliases });

  it('adds one with the names confirmed, and refuses a name two brands would share', async () => {
    expect(
      await add('PipeLoop', [
        { alias: 'Pipe Loop', matchCase: false, contextWords: [] },
        { alias: 'Loop', matchCase: true, contextWords: ['crm'] },
      ]),
    ).toEqual({ ok: true, name: 'PipeLoop' });
    const rivals = rivalItems(await brands(), new Map());
    expect(rivals).toMatchObject([
      {
        name: 'PipeLoop',
        sites: [],
        products: [],
        // Added without a website's check, as a name from the answers is; it counts toward the five.
        imported: false,
        names: [
          { name: 'PipeLoop', own: true, rules: '' },
          { name: 'Loop', rules: 'with these exact capitals, near “crm”' },
          { name: 'Pipe Loop', rules: '' },
        ],
      },
    ]);
    expect(await add('pipe loop')).toEqual({
      ok: false,
      error: '“pipe loop” already counts as PipeLoop. A name two brands share counts for neither.',
    });
    expect(
      await saveName(priya.supabase, workspaceId, {
        projectId,
        brandId: rivals[0]!.id,
        alias: 'Corvana',
        matchCase: null,
      }),
    ).toEqual({ ok: false, error: 'This project already tracks Corvana.' });
    // Someone outside the workspace learns nothing.
    expect(await add('Mine', [], outsider)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    expect(await brands(outsider)).toEqual([]);
  });

  it('saves no website without its accepted check (S07-09)', async () => {
    const unchecked = randomUUID();
    const [pipeloop] = topRivals(await brands());
    expect(await addRivalSite(priya.supabase, { brandId: pipeloop!.id, requestId: unchecked })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupUnchecked,
    });
    expect(
      await addRival(priya.supabase, workspaceId, projectId, {
        name: 'Briskly',
        requestId: unchecked,
        aliases: [],
      }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.setupUnchecked });
    expect(topRivals(await brands()).map((rival) => rival.name)).toEqual(['PipeLoop']);
    // A website saved earlier can be removed by a member, and by nobody else.
    await untyped(priya.supabase)
      .from('rival_domains')
      .insert({ workspace_id: workspaceId, brand_id: pipeloop!.id, domain: 'pipeloop.example' })
      .select('id')
      .single();
    const [site] = (await fetchRivalWebsites(priya.supabase, [pipeloop!])).get(pipeloop!.id) ?? [];
    expect(await removeRivalSite(outsider.supabase, workspaceId, { siteId: site!.id })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.rivalNotFound,
    });
    expect(await removeRivalSite(priya.supabase, workspaceId, { siteId: site!.id })).toEqual({
      ok: true,
      domain: 'pipeloop.example',
    });
  });

  it('holds a project to five rivals, and makes room when one is removed (S11-11)', async () => {
    for (const name of ['Briskly', 'Salesmint', 'Ledgerly', 'Moonmist'])
      expect(await add(name)).toEqual({ ok: true, name });
    expect(await add('Sixthly')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.rivalLimit });

    const byName = new Map((await brands()).map((brand) => [brand.name, brand.id]));
    const remove = (name: string, who: Person = priya) =>
      removeBrand(who.supabase, workspaceId, { projectId, brandId: byName.get(name) });
    // The client is not a rival, and nobody outside the workspace removes one.
    expect(await remove('Corvana')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.rivalNotFound });
    expect(await remove('Briskly', outsider)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.rivalNotFound });
    expect(await remove('Briskly')).toEqual({
      ok: true,
      name: 'Briskly',
      product: false,
      branded: 0,
      unbranded: 0,
    });
    expect(await add('Sixthly')).toEqual({ ok: true, name: 'Sixthly' });
    expect((await brands()).map((brand) => brand.name)).toEqual([
      'Corvana',
      'Ledgerly',
      'Moonmist',
      'PipeLoop',
      'Salesmint',
      'Sixthly',
    ]);
  });

  it('merges a name the answers use into a brand, or keeps it apart as its product (F4-07, F4-12)', async () => {
    const named = async (name: string) => (await brands()).find((brand) => brand.name === name)!;
    const merge = async (name: string, into: string, who: Person = priya) =>
      mergeName(who.supabase, workspaceId, { projectId, brandId: (await named(into)).id, name });
    expect(await merge('PipeLoop CRM', 'PipeLoop')).toMatchObject({
      ok: true,
      change: 'added',
      alias: 'PipeLoop CRM',
      brand: { name: 'PipeLoop' },
    });
    expect((await named('PipeLoop')).aliases.map((alias) => alias.alias)).toContain('PipeLoop CRM');
    expect(await merge('Mine', 'PipeLoop', outsider)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });

    const prompt = await untyped(priya.supabase)
      .from('prompts')
      .insert({
        workspace_id: workspaceId,
        project_id: projectId,
        text: 'Is Deskflow good for support teams?',
        intent: 'discovery',
        language: 'en',
        country: 'IN',
        schedule: 'weekly',
        status: 'active',
        is_branded: false,
      })
      .select('id')
      .single();
    expect(prompt.error).toBeNull();
    const marked = async () =>
      (await fetchPromptVersions(priya.supabase, projectId)).map(({ is_branded }) => is_branded);
    const apart = async (name: string, of: string, who: Person = priya) =>
      addProduct(who.supabase, workspaceId, { projectId, brandId: (await named(of)).id, name });
    // The project has its five rivals; a product takes nobody's place. It is the client's, so a prompt
    // that names it is branded (F2-03).
    expect(await apart('Deskflow', 'Corvana')).toMatchObject({
      ok: true,
      name: 'Deskflow',
      parent: { name: 'Corvana' },
      branded: 1,
      unbranded: 0,
    });
    expect(await marked()).toEqual([true]);
    const products = productsOf(await brands(), (await named('Corvana')).id);
    expect(products).toMatchObject([{ name: 'Deskflow' }]);
    expect(topRivals(await brands())).toHaveLength(5);
    expect(await apart('Deskflow Mini', 'Deskflow')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.mergeProduct,
    });
    expect(await apart('Mine', 'Corvana', outsider)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });
    expect(await removeBrand(priya.supabase, workspaceId, { projectId, brandId: products[0]!.id })).toEqual({
      ok: true,
      name: 'Deskflow',
      product: true,
      branded: 0,
      unbranded: 1,
    });
    expect(await marked()).toEqual([false]);
  });

  it('keeps the project’s own ignore list, and puts a name back (F4-08, S11-09)', async () => {
    const ignore = (name: string, reason: string, who: Person = priya) =>
      ignoreName(who.supabase, workspaceId, { projectId, name, reason });
    const ignored = async (who: Person = priya) => fetchIgnoredNames(who.supabase, projectId);
    expect(await ignore('SaaSReviewHub', 'not_a_brand')).toEqual({
      ok: true,
      name: 'SaaSReviewHub',
      reason: 'not_a_brand',
      client: 'Corvana',
    });
    expect(await ignore('Zentrail', 'not_tracked')).toMatchObject({ ok: true });
    // One entry a name, however it is written, and none for a name a tracked brand goes by.
    expect(await ignore('SAASREVIEWHUB', 'not_tracked')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.ignoredAlready,
    });
    expect(await ignore('Pipe Loop', 'not_tracked')).toEqual({
      ok: false,
      error: '“Pipe Loop” counts as PipeLoop, so it cannot be ignored.',
    });
    expect(await ignore('Mine', 'not_a_brand', outsider)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });
    const list = await ignored();
    expect(list).toMatchObject([
      { name: 'SaaSReviewHub', reason: 'not_a_brand' },
      { name: 'Zentrail', reason: 'not_tracked' },
    ]);
    expect(await ignored(outsider)).toEqual([]);

    const restore = (who: Person) =>
      restoreName(who.supabase, workspaceId, { projectId, ignoredId: list[0]!.id });
    expect(await restore(outsider)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.ignoredNotFound });
    expect(await restore(priya)).toEqual({ ok: true, name: 'SaaSReviewHub' });
    expect(await restore(priya)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.ignoredNotFound });
    // A name added as a rival is not ignored any more.
    const sixthly = (await brands()).find((brand) => brand.name === 'Sixthly')!;
    await removeBrand(priya.supabase, workspaceId, { projectId, brandId: sixthly.id });
    expect(await add('Zentrail')).toEqual({ ok: true, name: 'Zentrail' });
    expect(await ignored()).toEqual([]);
  });

  it('lets a member ask whether the numbers are being updated (F4-09, SP-05)', async () => {
    // The project has no answers, so no decision had anything to update.
    for (const who of [priya, outsider]) expect(await fetchUpdating(who.supabase, projectId)).toBe(false);
  });
});

describe('the founders’ console against the local Supabase (step 04 section 4.7)', () => {
  let customer: Person;

  beforeAll(async () => {
    customer = await person('customer', 'Meera Nair');
  }, 60_000);

  it('runs every /admin query and function on the real schema, and shows a customer nothing (SP-05, SP-31)', async () => {
    // A wrong column or argument fails here even though the rows are hidden.
    expect(await isPlatformAdmin(customer.supabase, customer.id)).toBe(false);
    expect(await fetchOpsView(customer.supabase, new Date())).toEqual({
      snapshot: null,
      pause: null,
      openAlerts: [],
      resolvedAlerts: [],
      deadLetters: [],
      moreDeadLetters: false,
      settledDeadLetters: [],
    });
    const refused = { ok: false, error: ADMIN_MESSAGES.notFounder };
    const nothing = '00000000-0000-4000-8000-000000000000';
    expect(await requestDeadLetterAction(customer.supabase, nothing, 'retry')).toEqual(refused);
    expect(await resumeSubmissions(customer.supabase)).toEqual(refused);
    expect(await resolveAlert(customer.supabase, nothing)).toEqual(refused);
    // Step 07's workspace tools (section 4.6): the same functions, refused to a customer.
    await expect(fetchAdminWorkspaces(customer.supabase)).rejects.toThrow('could not be read (42501)');
    await expect(fetchAuditLog(customer.supabase)).rejects.toThrow('could not be read (42501)');
    expect(
      await createPilotWorkspace(customer.supabase, {
        email: customer.email,
        name: 'Intruder',
        country: 'IN',
      }),
    ).toEqual(refused);
    expect(
      await setWorkspacePlan(customer.supabase, {
        workspaceId: nothing,
        planId: 'scale',
        days: '',
        limits: { prompts: 100_000 },
      }),
    ).toEqual(refused);
    expect(await extendWorkspacePlan(customer.supabase, { workspaceId: nothing, days: '30' })).toEqual(
      refused,
    );
    // Step 11's global ignore list (F4-08): empty to a customer, who can neither add nor take off.
    expect((await fetchGlobalNames(customer.supabase)).flatMap((group) => group.names)).toEqual([]);
    expect(await addGlobalName(customer.supabase, { name: 'Intruder', kind: 'generic' })).toEqual(refused);
    expect((await removeGlobalName(customer.supabase, nothing)).ok).toBe(false);
    // Step 14's switch for everybody's alerts (S14-20): not a customer's to see or turn.
    expect(await fetchAlertSwitch(customer.supabase)).toBeNull();
    expect(await setClientAlerts(customer.supabase, true)).toEqual(refused);
    expect(await setClientAlerts(customer.supabase, false)).toEqual(refused);
  });
});

describe('guided project setup against the local Supabase (step 07 section 4.2)', () => {
  let owner: Person;
  let outsider: Person;
  let workspaceId: string;

  beforeAll(async () => {
    [owner, outsider] = await Promise.all([person('setup', 'Nadia Khan'), person('outsider', 'Ravi Rao')]);
    const created = await createWorkspace(owner.supabase, {
      type: 'agency',
      name: 'Setup Agency',
      country: 'IN',
    });
    if (!created.ok) throw new Error(created.error);
    workspaceId = created.workspace.id;
    const chosen = await owner.supabase.rpc('choose_plan', {
      p_workspace_id: workspaceId,
      p_plan_id: 'trial',
    });
    expect(chosen.error).toBeNull();
  }, 60_000);

  it('files each request with the person’s session, and reads only the own workspace’s answers', async () => {
    const domain = await fileSiteCheck(owner.supabase, workspaceId, { kind: 'domain', site: 'corvana.com' });
    const rival = await fileSiteCheck(owner.supabase, workspaceId, {
      kind: 'rival',
      site: 'rivalco.com/crm',
    });
    const names = await fileNameCheck(owner.supabase, workspaceId, {
      brand: 'Corvana CRM',
      names: ['Corvana CRM', 'Corvana'],
      category: 'CRM software',
    });
    const facts = await fileFactsRead(owner.supabase, workspaceId, { site: 'corvana.com' });
    for (const filed of [domain, rival, names, facts]) expect(filed).toMatchObject({ ok: true });
    if (!domain.ok || !rival.ok) throw new Error('not filed');

    // No worker answers here, so each request is still waiting.
    const read = await readSetupAnswers(owner.supabase, workspaceId, [domain.id, rival.id]);
    expect(read).toMatchObject({ ok: true });
    if (read.ok) expect(read.answers.map((answer) => answer.state)).toEqual(['waiting', 'waiting']);
    expect(await readSetupAnswers(outsider.supabase, workspaceId, [domain.id])).toEqual({
      ok: true,
      answers: [],
    });
    expect(
      await fileSiteCheck(outsider.supabase, workspaceId, { kind: 'domain', site: 'corvana.com' }),
    ).toMatchObject({
      ok: false,
    });

    // A domain that has not passed its check cannot be saved, and nothing is.
    const setup = {
      brandName: 'Corvana CRM',
      market: 'IN',
      language: 'en',
      domains: [domain.id],
      rivals: [{ name: 'Rivalco', requestId: rival.id, aliases: [] }],
      prompts: [
        { text: 'best CRM software in India', intent: 'discovery', language: 'en', schedule: 'weekly' },
      ],
    };
    expect(await saveProjectSetup(owner.supabase, workspaceId, setup)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupUnchecked,
    });
    expect(await saveProjectSetup(outsider.supabase, workspaceId, setup)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notYours,
    });
    expect(await fetchProjects(owner.supabase, workspaceId)).toEqual([]);
  });
});

describe('the audit screens against the local Supabase (step 10)', () => {
  let owner: Person;
  let outsider: Person;
  let workspaceId: string;

  beforeAll(async () => {
    [owner, outsider] = await Promise.all([person('audits', 'Asha Menon'), person('stranger', 'Dev Shah')]);
    const created = await createWorkspace(owner.supabase, {
      type: 'agency',
      name: 'Audit Agency',
      country: 'IN',
    });
    if (!created.ok) throw new Error(created.error);
    workspaceId = created.workspace.id;
    const chosen = await owner.supabase.rpc('choose_plan', {
      p_workspace_id: workspaceId,
      p_plan_id: 'trial',
    });
    expect(chosen.error).toBeNull();
  }, 60_000);

  it('runs every query and function the screens use on the real schema, as a member (SP-05)', async () => {
    // A column members may not read, or a wrong argument, fails here even though there is no audit.
    const nothing = '00000000-0000-4000-8000-000000000000';
    const notFound = { ok: false, error: WORKSPACE_MESSAGES.auditNotFound };
    expect(await fetchAudits(owner.supabase, workspaceId)).toEqual([]);
    expect(await fetchAudit(owner.supabase, workspaceId, nothing)).toBeNull();
    expect(await hasAudits(owner.supabase, workspaceId)).toBe(false);
    expect(await fetchProgress(owner.supabase, nothing)).toBeNull();
    const start = await fetchAuditStart(
      owner.supabase,
      auditRow({ workspace_id: workspaceId, project_id: nothing, rivals: [] }),
    );
    expect(start).toMatchObject({ domains: ['lakeviewyoga.in'], checks: [], names: [], rivals: [] });
    expect(await extendLink(owner.supabase, nothing)).toEqual(notFound);
    expect(await printAgain(owner.supabase, nothing)).toEqual(notFound);
    expect(await trackAudit(owner.supabase, nothing, nothing)).toEqual(notFound);
    expect(await deleteAudit(owner.supabase, nothing)).toEqual(notFound);
    expect(await runAudit(owner.supabase, workspaceId, nothing, [])).toEqual(notFound);
  });

  it('starts no audit of a domain that has not passed its check, and none for an outsider (F1-01)', async () => {
    const domain = await fileSiteCheck(owner.supabase, workspaceId, { kind: 'domain', site: 'corvana.com' });
    if (!domain.ok) throw new Error(domain.error);
    const draft = {
      domains: [domain.id],
      brandName: 'Corvana CRM',
      category: 'CRM software',
      market: 'IN',
      language: 'en',
      rivals: ['PipeLoop', ''],
      atOnce: true,
    };
    expect(await createAudit(owner.supabase, workspaceId, draft)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupUnchecked,
    });
    expect(await createAudit(outsider.supabase, workspaceId, draft)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notYours,
    });
    expect(await fetchAudits(owner.supabase, workspaceId)).toEqual([]);
  });

  it('saves what the branding form reads, for the Owner and nobody outside (F6-01, SP-05)', async () => {
    const typed = {
      displayName: 'Northlight Studio',
      accent: 'F2B705',
      logo: 'data:image/png;base64,iVBORw0KGgo=',
      footer: 'Northlight Studio · Bengaluru',
      ctaLabel: 'Book a call',
      ctaUrl: 'northlight.example/call',
      senderName: 'Priya, Northlight & Co.',
      replyTo: 'Hello@Northlight.example',
    };
    const { branding, problems } = readBranding(typed);
    expect(problems).toEqual({});
    expect(await fetchBranding(owner.supabase, workspaceId)).toBeNull();
    expect(await saveBranding(owner.supabase, workspaceId, branding)).toEqual({ ok: true });
    // The database's own limits take everything the form lets through, as it is.
    expect(await fetchBranding(owner.supabase, workspaceId)).toEqual(branding);

    const { branding: fewer } = readBranding({ ...brandingValues(null), displayName: 'Northlight' });
    expect(await saveBranding(owner.supabase, workspaceId, fewer)).toEqual({ ok: true });
    expect(await saveBranding(outsider.supabase, workspaceId, branding)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notAdmin,
    });
    expect(await fetchBranding(outsider.supabase, workspaceId)).toBeNull();
    expect(await fetchBranding(owner.supabase, workspaceId)).toEqual(fewer);
  });
});

describe('the Sources screen and the fix list against the local Supabase (step 12)', () => {
  /** An id that is nobody's. */
  const NOTHING = '00000000-0000-4000-8000-000000000000';
  const notYours = { ok: false, error: WORKSPACE_MESSAGES.notYours };
  let priya: Person;
  let outsider: Person;
  let workspaceId: string;
  let projectId: string;
  let promptId: string;

  beforeAll(async () => {
    [priya, outsider] = await Promise.all([
      person('sources', 'Priya Shah'),
      person('sources-outsider', 'Sam Outside'),
    ]);
    const created = await createWorkspace(priya.supabase, {
      type: 'agency',
      name: 'Sources Agency',
      country: 'IN',
    });
    if (!created.ok) throw new Error(created.error);
    workspaceId = created.workspace.id;
    const chosen = await priya.supabase.rpc('choose_plan', {
      p_workspace_id: workspaceId,
      p_plan_id: 'trial',
    });
    expect(chosen.error).toBeNull();
    const add = async (table: string, row: Record<string, unknown>): Promise<string> => {
      const { data, error } = await untyped(priya.supabase)
        .from(table)
        .insert({ workspace_id: workspaceId, ...row })
        .select('id')
        .single();
      expect(error, table).toBeNull();
      return data!.id;
    };
    projectId = await add('projects', {
      brand_name: 'Corvana',
      market: 'IN',
      language: 'en',
      status: 'active',
    });
    await add('brands', { project_id: projectId, name: 'Corvana', role: 'client' });
    // Words of its own: clients who ask the same question are checked in one hour, and the scheduler's
    // tests, which run beside this, ask "best crm for small business in india".
    promptId = await add('prompts', {
      project_id: projectId,
      text: `which crm would a small sales team pick ${randomUUID().slice(0, 8)}`,
      intent: 'discovery',
      language: 'en',
      country: 'IN',
    });
  }, 60_000);

  it('runs every query and function of the Sources screen on the real schema (F5-01 to F5-08, SP-05)', async () => {
    // Only the worker counts answers and reads pages, so there is nothing to see here. A column that
    // members may not read, or a wrong argument, fails all the same.
    const { supabase } = priya;
    expect(await fetchSnapshot(supabase, projectId)).toBeNull();
    expect(await fetchReadPages(supabase, projectId)).toEqual([]);
    expect(await fetchUnreadPages(supabase, projectId)).toEqual([]);
    expect(await fetchSites(supabase, projectId)).toEqual([]);
    expect(await fetchPagesOfSite(supabase, projectId, 'bestcrmguide.in')).toEqual([]);
    expect(await fetchOwnPages(supabase, projectId)).toEqual([]);
    expect(await fetchSiteCheck(supabase, projectId)).toBeNull();
    expect(await fetchFixesOfSources(supabase, projectId)).toEqual([]);
    expect(await fetchRequests(supabase, projectId, 'page_check')).toEqual([]);
    expect(await fetchCiting(supabase, projectId, { site: 'bestcrmguide.in', source: null })).toBeNull();
    // The answers behind a source, in the list and in its CSV.
    const cited = { p_project_id: projectId, p_check_ids: [NOTHING], p_link_ids: [NOTHING] };
    expect(await supabase.rpc('answers_behind', cited)).toMatchObject({ data: [], error: null });
    expect(await supabase.rpc('answers_export', cited)).toMatchObject({ data: [], error: null });

    expect(await createFixForPage(supabase, workspaceId, { projectId, pageId: NOTHING }, new Date())).toEqual(
      { ok: false, error: WORKSPACE_MESSAGES.pageGone },
    );
    const { error } = await supabase.rpc('create_fix', {
      p_project_id: projectId,
      p_type: 'get_listed',
      p_title: 'Get listed',
      p_targets: [],
      p_page_id: NOTHING,
      p_due_on: '2027-01-10',
    });
    expect(error?.hint).toBe('fix_page');
    expect(await markNamesUs(supabase, NOTHING, true)).toEqual(notYours);
    expect(await askForPageCheck(supabase, NOTHING)).toEqual(notYours);
  });

  it('has the client’s site checked for a member who asks, once at a time (F5-07, SP-05)', async () => {
    expect(await askForSiteCheck(priya.supabase, projectId)).toEqual({ ok: true });
    expect(await askForSiteCheck(priya.supabase, projectId)).toEqual({ ok: true });
    expect(await fetchRequests(priya.supabase, projectId, 'site_check')).toMatchObject([
      { page_id: null, state: 'pending', requested_by: priya.id, fresh: true, failure: null },
    ]);
    expect(await askForSiteCheck(outsider.supabase, projectId)).toEqual(notYours);
    expect(await fetchRequests(outsider.supabase, projectId, 'site_check')).toEqual([]);
  });

  it('takes a fix from its first day to “Won”, for a member and never from outside (F5-09 to F5-11, SP-05)', async () => {
    const { supabase } = priya;
    const now = new Date();
    const form = {
      title: 'Get listed on “Top 10 CRM tools”',
      page: 'bestcrmguide.in/top-10',
      dueOn: '2027-01-10',
      notes: 'Priya knows the editor',
      ownerRole: 'Agency content lead',
      ownerId: '',
      promptIds: [promptId],
      engines: ['chatgpt', 'gemini'],
    };
    const type = 'get_listed';
    expect(await addFix(outsider.supabase, { projectId, type, ...form })).toEqual(notYours);
    const added = await addFix(supabase, { projectId, type, ...form });
    if (!added.ok) throw new Error(added.error);
    const { id } = added;

    const listed = async () => (await fetchFixes(supabase, projectId))[0];
    expect(await listed()).toMatchObject({
      id,
      type,
      title: form.title,
      page_url: 'https://bestcrmguide.in/top-10',
      source_page_id: null,
      priority: 'normal',
      status: 'todo',
      owner_role: 'Agency content lead',
      owner_id: null,
      due_on: '2027-01-10',
      notes: 'Priya knows the editor',
      done_at: null,
      evidence: null,
      won_supported: false,
    });
    expect(await fetchFixTargets(supabase, projectId)).toEqual([
      { fix_id: id, prompt_id: promptId, engines: ['chatgpt', 'gemini'] },
    ]);
    expect(await fetchOpenFixes(supabase, workspaceId)).toEqual(new Map([[projectId, 1]]));
    expect(
      await fetchPageOfFix(supabase, projectId, {
        source_page_id: null,
        page_url: 'https://bestcrmguide.in/top-10',
      }),
    ).toBeNull();
    // Its brief is asked for with it, and asking again joins that request.
    expect(await askForBrief(supabase, id)).toEqual({ ok: true });
    expect(await fetchRequests(supabase, projectId, 'brief', id)).toMatchObject([
      { state: 'pending', requested_by: priya.id, failure: null },
    ]);
    expect(await fetchBrief(supabase, projectId, id)).toEqual({ brief: null, brief_at: null });

    // Given to somebody on the team, and to nobody else.
    expect(await fetchPeople(supabase, workspaceId)).toEqual([{ user_id: priya.id, name: 'Priya Shah' }]);
    expect(await setFixOwner(supabase, workspaceId, { fixId: id, owner: personValue(outsider.id) })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.fixOwner,
    });
    expect(await setFixOwner(supabase, workspaceId, { fixId: id, owner: personValue(priya.id) })).toEqual({
      ok: true,
      notice: 'Owner set: Priya Shah.',
    });
    const edit = {
      ...form,
      fixId: id,
      title: 'Ask to be listed',
      dueOn: '',
      ownerRole: '',
      ownerId: priya.id,
      ownerBefore: { role: null, id: priya.id },
      engines: ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'],
      targetsChanged: true,
    };
    expect(await editFix(supabase, workspaceId, edit)).toEqual({ ok: true });
    expect(await listed()).toMatchObject({
      title: 'Ask to be listed',
      due_on: null,
      owner_role: null,
      owner_id: priya.id,
    });
    expect(await fetchFixTargets(supabase, projectId)).toMatchObject([
      { prompt_id: promptId, engines: null },
    ]);

    // Done, it is watched; "Won" is a person's word, with the evidence or with a note.
    const move = (status: string, note = '', who: Person = priya) =>
      setFixStatus(who.supabase, { fixId: id, status, note }, now);
    expect(await move('done', '', outsider)).toEqual(notYours);
    expect(await move('done')).toEqual({
      ok: true,
      notice: expect.stringMatching(/^Marked done\. Measuring its target questions until \d/) as string,
    });
    expect(await editFix(supabase, workspaceId, edit)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.fixTargetsSettled,
    });
    expect(await putOffSuggestion(supabase, id)).toEqual({ ok: true });
    expect(await listed()).toMatchObject({ status: 'done', dismissed_weeks: 0 });
    expect(await move('won')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixNoteNeeded });
    expect(await move('won', 'The guide lists Corvana now.')).toEqual({
      ok: true,
      notice: 'Marked as Won with your note.',
    });
    expect(await listed()).toMatchObject({ status: 'won', won_note: 'The guide lists Corvana now.' });
    expect(await fetchOpenFixes(supabase, workspaceId)).toEqual(new Map());

    // Outside, there is no fix to see or to change.
    expect(await fetchFixes(outsider.supabase, projectId)).toEqual([]);
    expect(
      await setFixOwner(outsider.supabase, workspaceId, { fixId: id, owner: personValue(outsider.id) }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixGone });
    await expect(fetchPeople(outsider.supabase, workspaceId)).rejects.toThrow(/Only its members/);

    // The audit log says who did what (SP-32).
    const { data: log } = await supabase
      .from('audit_log')
      .select('id, actor_id, action, entity_id, details, created_at')
      .eq('workspace_id', workspaceId)
      .eq('entity_id', id)
      .order('id');
    expect((log ?? []).map((entry) => describeAuditEntry(entry, new Map([[priya.id, priya.name]])))).toEqual([
      'Priya Shah added a fix: Get listed on “Top 10 CRM tools”',
      'Priya Shah moved a fix from To do to Done: Ask to be listed',
      'Priya Shah moved a fix from Done to Won without before-and-after evidence: Ask to be listed. Note: “The guide lists Corvana now.”',
    ]);
  });
});

describe('a client’s live view against the local Supabase (step 13; F6-12)', () => {
  let priya: Person;
  let outsider: Person;
  let workspace: { readonly id: string; readonly name: string };
  let projectId: string;

  beforeAll(async () => {
    [priya, outsider] = await Promise.all([
      person('live-view', 'Priya Shah'),
      person('live-view-outsider', 'Sam Outside'),
    ]);
    const created = await createWorkspace(priya.supabase, {
      type: 'agency',
      name: 'Live View Agency',
      country: 'IN',
    });
    if (!created.ok) throw new Error(created.error);
    workspace = created.workspace;
    const chosen = await priya.supabase.rpc('choose_plan', {
      p_workspace_id: workspace.id,
      p_plan_id: 'trial',
    });
    expect(chosen.error).toBeNull();
    const add = async (table: string, row: Record<string, unknown>): Promise<string> => {
      const { data, error } = await untyped(priya.supabase)
        .from(table)
        .insert({ workspace_id: workspace.id, ...row })
        .select('id')
        .single();
      expect(error, table).toBeNull();
      return data!.id;
    };
    projectId = await add('projects', {
      brand_name: 'Corvana CRM',
      market: 'IN',
      language: 'en',
      status: 'active',
    });
    await add('brands', { project_id: projectId, name: 'Corvana', role: 'client' });
  }, 60_000);

  it('goes from its first link to a new one, for a member, a visitor and never for an outsider', async () => {
    const { supabase } = priya;
    // Whoever has the link, with no account and no session.
    const visitor = browser();
    const opened = (token: string, pass: string | null = null) => readSharedView(visitor, token, pass);

    expect(await fetchViewLink(supabase, projectId)).toBeNull();
    expect(await issueViewLink(supabase, workspace, projectId, '')).toEqual({ ok: true });
    const link = (await fetchViewLink(supabase, projectId))!;
    expect(link).toMatchObject({
      agency_path: 'live-view-agency',
      sections: ['tiles', 'trend', 'prompts'],
      has_passcode: false,
      views: 0,
      last_viewed_at: null,
    });

    const shared = await opened(link.token);
    if (shared?.state !== 'open') throw new Error(`The view is ${shared?.state ?? 'not there'}`);
    expect(shared).toMatchObject({
      path: 'live-view-agency',
      agency: { name: 'Live View Agency', white_label: false, contact: priya.email },
      name: 'Corvana CRM',
      client: { name: 'Corvana' },
      week: null,
    });
    expect(liveView(shared)).toMatchObject({ sub: 'India', waiting: true, tiles: null, fixes: null });
    // A visitor's opening counts, and a member's own does not.
    for (const reader of [visitor, supabase])
      expect((await reader.rpc('count_link_view', { p_token: link.token })).error).toBeNull();
    expect(await fetchViewLink(supabase, projectId)).toMatchObject({ views: 1 });

    expect(await setViewSections(supabase, link.id, ['fixes', 'tiles'])).toEqual({ ok: true });
    expect(await opened(link.token)).toMatchObject({ sections: ['tiles', 'fixes'] });
    expect(await setViewSections(supabase, link.id, [])).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.viewSections,
    });

    expect(await setViewPasscode(supabase, link.id, ' corvana 2026 ')).toEqual({
      ok: true,
      passcode: 'corvana 2026',
    });
    expect(await opened(link.token)).toMatchObject({ state: 'locked' });
    const unlock = async (passcode: string) =>
      (await visitor.rpc('unlock_view', { p_token: link.token, p_passcode: passcode })).data;
    expect(await unlock('corvana 2025')).toEqual({ state: 'wrong' });
    const unlocked = await unlock('corvana 2026');
    if (unlocked?.state !== 'open') throw new Error(`The passcode gave ${unlocked?.state ?? 'nothing'}`);
    expect(await opened(link.token, unlocked.pass)).toMatchObject({ state: 'open' });

    // Not theirs to see, to change or to replace.
    const notYours = { ok: false, error: WORKSPACE_MESSAGES.notYours };
    expect(await fetchViewLink(outsider.supabase, projectId)).toBeNull();
    expect(await setViewSections(outsider.supabase, link.id, ['tiles'])).toEqual(notYours);
    expect(await setViewPasscode(outsider.supabase, link.id, null)).toEqual(notYours);
    const forged = await outsider.supabase.rpc('issue_view_link', {
      p_project_id: projectId,
      p_agency_path: 'live-view-agency',
    });
    expect(forged.error?.hint).toBe('not_member');

    // The new link keeps the sections and the passcode; the old one says whom to ask.
    expect(await issueViewLink(supabase, workspace, projectId, link.id)).toEqual({ ok: true });
    const next = (await fetchViewLink(supabase, projectId))!;
    expect(next).toMatchObject({ sections: ['tiles', 'fixes'], has_passcode: true, views: 0 });
    expect(next.token).not.toBe(link.token);
    expect(await opened(link.token, unlocked.pass)).toMatchObject({ state: 'stopped' });
    expect(await opened(next.token, unlocked.pass)).toMatchObject({ state: 'locked' });
    expect(await setViewPasscode(supabase, next.id, null)).toEqual({ ok: true, passcode: null });
    expect(await opened(next.token)).toMatchObject({ state: 'open' });
  });
});

describe('the Reports page against the local Supabase (step 13; F6-06, F6-11, F6-14)', () => {
  let priya: Person;
  let outsider: Person;
  let workspace: { readonly id: string; readonly name: string };
  let projectId: string;
  const now = new Date();
  /** The month before this one, whose report anybody may ask for. */
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);

  beforeAll(async () => {
    [priya, outsider] = await Promise.all([
      person('reports', 'Priya Shah'),
      person('reports-outsider', 'Sam Outside'),
    ]);
    const created = await createWorkspace(priya.supabase, {
      type: 'agency',
      name: 'Reports Agency',
      country: 'IN',
    });
    if (!created.ok) throw new Error(created.error);
    workspace = created.workspace;
    const chosen = await priya.supabase.rpc('choose_plan', {
      p_workspace_id: workspace.id,
      p_plan_id: 'trial',
    });
    expect(chosen.error).toBeNull();
    const { data, error } = await untyped(priya.supabase)
      .from('projects')
      .insert({
        workspace_id: workspace.id,
        brand_name: 'Corvana CRM',
        market: 'IN',
        language: 'en',
        status: 'active',
      })
      .select('id')
      .single();
    expect(error).toBeNull();
    projectId = data!.id;
  }, 60_000);

  it('keeps when its reports go out, for the workspace’s own people alone', async () => {
    const { supabase } = priya;
    expect(await fetchSchedules(supabase, projectId)).toEqual({
      monthly: { kind: 'monthly', enabled: false, send_on: 'first_of_month', hold: true },
      weekly: { kind: 'weekly', enabled: false, send_on: 'monday', hold: true },
    });
    const monthly = { kind: 'monthly', enabled: true, sendOn: 'second_working_day', hold: false };
    expect(await setSchedule(supabase, projectId, { ...monthly, sendOn: 'friday' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.reportSchedule,
    });
    expect(
      await setSchedule(supabase, projectId, {
        kind: 'weekly',
        enabled: false,
        sendOn: 'friday',
        hold: false,
      }),
    ).toEqual({ ok: true });
    expect(await setSchedule(supabase, projectId, monthly)).toEqual({ ok: true });
    expect(await fetchSchedules(supabase, projectId)).toEqual({
      monthly: { kind: 'monthly', enabled: true, send_on: 'second_working_day', hold: false },
      weekly: { kind: 'weekly', enabled: false, send_on: 'friday', hold: false },
    });

    expect((await fetchSchedules(outsider.supabase, projectId)).monthly.enabled).toBe(false);
    expect(await setSchedule(outsider.supabase, projectId, { ...monthly, enabled: false })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notYours,
    });
  });

  it('keeps the list of readers, each with a clock of their own', async () => {
    const { supabase } = priya;
    const add = (email: string) => addRecipient(supabase, projectId, { email, timeZone: 'Asia/Kolkata' });
    expect(await add('Meera@corvana.example')).toEqual({ ok: true, notice: 'Recipient added.' });
    expect(await add('meera@corvana.example')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.recipientExists,
    });
    const [meera] = await fetchRecipients(supabase, projectId);
    expect(meera).toMatchObject({ email: 'meera@corvana.example', time_zone: 'Asia/Kolkata', paused: null });
    const change = (timeZone: string) =>
      updateRecipient(supabase, meera!.id, { name: 'Meera Kulkarni', note: 'Head of marketing', timeZone });
    // Every place the page offers must be one that the database knows.
    const zones = timeZones().flatMap((region) => region.zones.map(({ zone }) => zone));
    for (const zone of ['Asia/Yangon', 'America/Argentina/Buenos_Aires', 'Europe/Kyiv']) {
      expect(zones).toContain(zone);
      expect(await change(zone), zone).toEqual({ ok: true });
    }
    expect(await change('Mars/Olympus')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.timeZone });
    expect(await fetchRecipients(supabase, projectId)).toMatchObject([
      { name: 'Meera Kulkarni', note: 'Head of marketing', time_zone: 'Europe/Kyiv' },
    ]);
    expect(await resumeRecipient(supabase, meera!.id)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.recipientPaused,
    });

    // To somebody outside it is not there, as it is not once it was taken off.
    const gone = { ok: false, error: WORKSPACE_MESSAGES.recipientGone };
    expect(await fetchRecipients(outsider.supabase, projectId)).toEqual([]);
    expect(await removeRecipient(outsider.supabase, meera!.id)).toEqual(gone);
    expect(await fetchRecipients(supabase, projectId)).toHaveLength(1);
    expect(await removeRecipient(supabase, meera!.id)).toEqual({ ok: true });
    expect(await fetchRecipients(supabase, projectId)).toEqual([]);
    expect(await removeRecipient(supabase, meera!.id)).toEqual(gone);
    expect(await change('Asia/Kolkata')).toEqual(gone);
  });

  it('asks for a report, which nobody else can see or touch, and logs it all', async () => {
    const { supabase } = priya;
    expect(await fetchArchive(supabase, projectId, 1)).toEqual({ lines: [], more: false });
    expect(await requestReport(supabase, projectId, `monthly:${month}`)).toEqual({ ok: true });
    // The worker makes it. From here on the report is only read: the worker's own tests set waiting
    // ones aside while they run, and a change to it would wait for them.
    const { lines, more } = await fetchArchive(supabase, projectId, 1);
    expect(more).toBe(false);
    expect(lines).toMatchObject([
      {
        kind: 'monthly',
        period_from: month,
        requested_by: priya.id,
        send_on: null,
        hold: true,
        state: 'preparing',
        pdf_state: 'none',
        title: null,
        summary: null,
      },
    ]);
    const report = lines[0]!.id;
    expect(await fetchDeliveries(supabase, [report])).toEqual([]);
    expect((await fetchReportLinks(supabase, [report])).size).toBe(0);
    expect(await fetchMadeReport(supabase, projectId, 'monthly', null)).toBeNull();
    expect(await fetchMadeReport(supabase, projectId, 'monthly', report)).toBeNull();
    expect(await fetchProjectsOfReports(supabase, [report])).toEqual(new Map([[report, projectId]]));
    const store = { getFile: () => Promise.reject(new Error('Nothing is to be read')) };
    const pdf = (asker: Person) =>
      memberReportPdf({ supabase: asker.supabase, userId: asker.id }, workspace.id, projectId, report, store);
    expect((await pdf(priya)).status).toBe(404);
    expect((await pdf(outsider)).status).toBe(404);

    const notYours = { ok: false, error: WORKSPACE_MESSAGES.notYours };
    expect(await fetchArchive(outsider.supabase, projectId, 1)).toEqual({ lines: [], more: false });
    expect(await requestReport(outsider.supabase, projectId, `monthly:${month}`)).toEqual(notYours);
    expect(await approveReport(outsider.supabase, report, now)).toEqual(notYours);
    expect(await discardReport(outsider.supabase, report)).toEqual(notYours);
    expect(await resendReport(outsider.supabase, report)).toEqual(notYours);
    expect(await printReportAgain(outsider.supabase, report)).toEqual(notYours);
    expect(await commentReport(outsider.supabase, report, 'report', 'Ours now')).toEqual(notYours);

    const { data: log, error } = await supabase
      .from('audit_log')
      .select('id, actor_id, action, entity_id, details, created_at')
      .eq('workspace_id', workspace.id)
      .like('action', 'report.%')
      .order('id');
    expect(error).toBeNull();
    const names = new Map([
      [priya.id, 'Priya Shah'],
      [projectId, 'Corvana CRM'],
      [report, 'Corvana CRM'],
    ]);
    expect(log!.map((entry) => describeAuditEntry(entry, names))).toEqual([
      'Priya Shah turned off the weekly summary of Corvana CRM',
      'Priya Shah set the monthly report of Corvana CRM: 2nd working day of each month, without approval',
      'Priya Shah added meera@corvana.example to the reports of Corvana CRM',
      'Priya Shah took meera@corvana.example off the reports of Corvana CRM',
      `Priya Shah asked for “${reportTitle({ kind: 'monthly', from: month })}” of Corvana CRM`,
    ]);
  });
});

describe('the Alerts page and the facts sheet against the local Supabase (step 14; F7-04 to F7-07)', () => {
  let priya: Person;
  let outsider: Person;
  let workspace: { readonly id: string; readonly name: string };
  let projectId: string;

  beforeAll(async () => {
    [priya, outsider] = await Promise.all([
      person('alerts', 'Priya Shah'),
      person('alerts-outsider', 'Sam Outside'),
    ]);
    const created = await createWorkspace(priya.supabase, {
      type: 'agency',
      name: 'Alerts Agency',
      country: 'IN',
    });
    if (!created.ok) throw new Error(created.error);
    workspace = created.workspace;
    const chosen = await priya.supabase.rpc('choose_plan', {
      p_workspace_id: workspace.id,
      p_plan_id: 'trial',
    });
    expect(chosen.error).toBeNull();
    const { data, error } = await untyped(priya.supabase)
      .from('projects')
      .insert({
        workspace_id: workspace.id,
        brand_name: 'Corvana CRM',
        market: 'IN',
        language: 'en',
        status: 'active',
      })
      .select('id')
      .single();
    expect(error).toBeNull();
    projectId = data!.id;
  }, 60_000);

  it('runs every query of its three tabs and of the menu’s count on the real schema (SP-05)', async () => {
    // Only the worker writes alerts, so there are none; a wrong column or filter fails here all the same.
    for (const { supabase } of [priya, outsider]) {
      expect(await fetchInbox(supabase, workspace.id, [projectId], 1)).toEqual({ alerts: [], more: false });
      expect(await fetchInbox(supabase, workspace.id, [], 2)).toEqual({ alerts: [], more: false });
      expect(await fetchOpenAlerts(supabase, workspace.id, [projectId], 5)).toEqual([]);
      expect(await fetchLatestAlert(supabase, workspace.id, [projectId])).toBeNull();
      expect((await fetchOpenCounts(supabase, workspace.id)).size).toBe(0);
      expect((await fetchNotices(supabase, [randomUUID()])).size).toBe(0);
      expect(await fetchLastJudged(supabase, projectId)).toEqual([]);
      for (const rule of SWITCHED_RULES) expect(await fetchLastSent(supabase, projectId, rule)).toBeNull();
      expect(typeof (await fetchAlertsOn(supabase))).toBe('boolean');
    }
  });

  it('watches a project from its first day, and keeps what is set about it (F7-05, F7-07)', async () => {
    const { supabase } = priya;
    const settings = async (asker = priya) =>
      (await fetchAlertSettings(asker.supabase, workspace.id)).get(projectId);
    const rules = { sov_drop: true, new_rival: true, wrong_fact: true };
    expect(await settings()).toEqual({
      project_id: projectId,
      ...rules,
      quiet_from: 21,
      slack_channel_id: null,
      slack_channel_name: null,
      slack_failure: null,
      slack_failed_at: null,
      muted_until: null,
    });
    const list = async (asker = priya) =>
      (await fetchAlertRecipients(asker.supabase, workspace.id)).get(projectId);
    expect(await list()).toEqual([priya.id]);

    expect((await setRule(supabase, projectId, { rule: 'wrong_fact', on: false })).ok).toBe(true);
    expect((await setQuietHours(supabase, projectId, '')).ok).toBe(true);
    expect((await setMuted(supabase, projectId, true)).ok).toBe(true);
    const muted = await settings();
    expect(muted).toMatchObject({ ...rules, wrong_fact: false, quiet_from: null });
    expect(Date.parse(muted!.muted_until!) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect((await setMuted(supabase, projectId, false)).ok).toBe(true);
    expect(await settings()).toMatchObject({ muted_until: null });
    expect((await setRecipient(supabase, projectId, { userId: priya.id, on: false })).ok).toBe(true);
    expect(await list()).toBeUndefined();
    expect(await setRecipient(supabase, projectId, { userId: outsider.id, on: true })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.alertRecipient,
    });
    expect(await fetchMyTimeZone(supabase, workspace.id, priya.id)).toBeNull();
    expect((await setMyTimeZone(supabase, workspace.id, 'Europe/London')).ok).toBe(true);
    expect(await fetchMyTimeZone(supabase, workspace.id, priya.id)).toBe('Europe/London');

    // Somebody outside sees none of it and changes none of it.
    const notYours = { ok: false, error: WORKSPACE_MESSAGES.notYours };
    expect(await settings(outsider)).toBeUndefined();
    expect(await list(outsider)).toBeUndefined();
    const { supabase: theirs } = outsider;
    expect(await setRule(theirs, projectId, { rule: 'wrong_fact', on: true })).toEqual(notYours);
    expect(await setQuietHours(theirs, projectId, '22')).toEqual(notYours);
    expect(await setMuted(theirs, projectId, true)).toEqual(notYours);
    expect(await setRecipient(theirs, projectId, { userId: outsider.id, on: true })).toEqual(notYours);
    expect(await setMyTimeZone(theirs, workspace.id, 'Asia/Kolkata')).toEqual(notYours);
    expect(await settings()).toMatchObject({ wrong_fact: false, quiet_from: null, muted_until: null });

    const { data: log, error } = await supabase
      .from('audit_log')
      .select('id, actor_id, action, entity_id, details, created_at')
      .eq('workspace_id', workspace.id)
      .like('action', 'alerts.%')
      .order('id');
    expect(error).toBeNull();
    const names = new Map([
      [priya.id, 'Priya Shah'],
      [projectId, 'Corvana CRM'],
    ]);
    const words = log!.map((entry) => describeAuditEntry(entry, names));
    expect(words[2]).toMatch(/^Priya Shah muted the alerts of Corvana CRM until \d+ \w+ \d{4}$/);
    expect(words.toSpliced(2, 1)).toEqual([
      'Priya Shah turned off “Wrong fact” alerts for Corvana CRM',
      'Priya Shah turned off quiet hours for the alerts of Corvana CRM',
      'Priya Shah ended the mute on the alerts of Corvana CRM',
      'Priya Shah left the list for the alerts of Corvana CRM',
    ]);
  });

  it('connects the workspace’s Slack, and shows its token to nobody (F7-06, SP-30)', async () => {
    const { supabase } = priya;
    const app = {
      clientId: '1234.5678',
      clientSecret: 'client-secret',
      key: randomBytes(32).toString('base64'),
    };
    // Slack, played by a function: each code belongs to a workspace of its own there.
    const teamOf = (name: string) =>
      `T${name.toUpperCase()}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
    const teams = { north: teamOf('north'), south: teamOf('south') };
    const asked: string[] = [];
    const slack = (url: string, init: RequestInit) => {
      const method = new URL(url).pathname.replace('/api/', '');
      asked.push(`${method} ${new Headers(init.headers).get('authorization')?.replace(/^Basic .*/, 'us')}`);
      if (method === 'oauth.v2.access') {
        const code = new URLSearchParams(init.body as string).get('code') as keyof typeof teams;
        return Promise.resolve(
          Response.json({
            ok: true,
            scope: 'chat:write,chat:write.public,channels:read,groups:read',
            token_type: 'bot',
            access_token: `token-of-${code}`,
            bot_user_id: 'U0BOT',
            team: { id: teams[code], name: `Slack ${code}` },
          }),
        );
      }
      const channels = [{ id: 'C0CORV', name: 'client-corvana', is_private: false }];
      return Promise.resolve(Response.json({ ok: true, channels }));
    };
    const options = { fetch: slack as typeof fetch };
    const connect = (asker: Person, code: string) =>
      finishConnection(
        { supabase: asker.supabase, userId: asker.id },
        app,
        { workspaceId: workspace.id, begun: true, error: null, code, origin: 'https://app.example.com' },
        options,
      );
    const connection = (asker = priya) => fetchSlackConnection(asker.supabase, workspace.id);
    const channels = (asker = priya) =>
      channelsResponse({ supabase: asker.supabase, userId: asker.id }, workspace.id, app, options);
    const corvana = { id: 'C0CORV', name: 'client-corvana' };
    const channelNow = async () =>
      (await fetchAlertSettings(supabase, workspace.id)).get(projectId)?.slack_channel_name;

    expect(await connection()).toBeNull();
    expect((await channels()).status).toBe(409);
    expect(await setChannel(supabase, projectId, corvana)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.slackNotConnected,
    });

    expect(await connect(priya, 'north')).toBe('connected');
    expect(await connection()).toMatchObject({
      team_name: 'Slack north',
      connected_by: priya.id,
      lost_at: null,
      lost_reason: null,
    });
    const listed = await channels();
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ channels: [{ ...corvana, isPrivate: false }], complete: true });
    expect(asked).toEqual(['oauth.v2.access us', 'conversations.list Bearer token-of-north']);
    // The Data API gives the token to nobody, encrypted as it is.
    const everything = await supabase.from('slack_connections').select();
    expect(everything.data).toBeNull();
    expect(everything.error?.code).toBe('42501');

    expect((await setChannel(supabase, projectId, corvana)).ok).toBe(true);
    expect(await channelNow()).toBe('client-corvana');
    expect(await setChannel(supabase, projectId, { ...corvana, id: '#alerts' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.slackChannel,
    });

    // Somebody outside sees no connection, and can neither use, replace nor end it.
    expect(await connection(outsider)).toBeNull();
    expect((await channels(outsider)).status).toBe(404);
    expect(await connect(outsider, 'south')).toBe('refused');
    expect(await disconnect(outsider.supabase, app, workspace.id, options)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notAdmin,
    });
    expect((await setChannel(outsider.supabase, projectId, { id: '', name: '' })).ok).toBe(false);
    expect(await channelNow()).toBe('client-corvana');
    expect(asked).toHaveLength(2);

    // Another Slack takes its place: the first one's token is given up, and its channels are gone.
    expect(await connect(priya, 'south')).toBe('connected');
    expect(asked.slice(2)).toEqual(['oauth.v2.access us', 'auth.revoke Bearer token-of-north']);
    expect(await channelNow()).toBeNull();
    expect(await disconnect(supabase, app, workspace.id, options)).toEqual({
      ok: true,
      outcome: 'disconnected',
    });
    expect(asked.at(-1)).toBe('auth.revoke Bearer token-of-south');
    expect(await connection()).toBeNull();

    const { data: log } = await supabase
      .from('audit_log')
      .select('id, actor_id, action, entity_id, details, created_at')
      .eq('workspace_id', workspace.id)
      .like('action', 'slack.%')
      .order('id');
    expect(log!.map((entry) => describeAuditEntry(entry, new Map([[priya.id, 'Priya Shah']])))).toEqual([
      'Priya Shah connected Slack: Slack north',
      'Priya Shah connected Slack: Slack south',
      'Priya Shah disconnected Slack: Slack south',
    ]);
  });

  it('keeps the facts sheet for the workspace’s own people alone (F7-04)', async () => {
    const { supabase } = priya;
    const starter = { projectId, field: 'plan', value: ' Starter plan:  ₹799 a month' };
    expect(await addFact(supabase, workspace.id, starter)).toEqual({
      ok: true,
      field: 'plan',
      value: 'Starter plan: ₹799 a month',
    });
    expect(await addFact(supabase, workspace.id, starter)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.factTaken,
    });
    const [line] = await fetchFacts(supabase, workspace.id, projectId);
    expect(line).toMatchObject({ field: 'plan', source: 'user', source_url: null });
    expect(line!.confirmed_at).not.toBeNull();
    expect(
      await saveFact(supabase, workspace.id, { factId: line!.id, value: 'Starter plan: ₹899 a month' }),
    ).toMatchObject({ ok: true, value: 'Starter plan: ₹899 a month' });

    const gone = { ok: false, error: WORKSPACE_MESSAGES.factGone };
    const { supabase: theirs } = outsider;
    expect(await fetchFacts(theirs, workspace.id, projectId)).toEqual([]);
    expect(await addFact(theirs, workspace.id, starter)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });
    expect(await saveFact(theirs, workspace.id, { factId: line!.id, value: 'Free for all' })).toEqual(gone);
    expect(await removeFact(theirs, workspace.id, line!.id)).toEqual(gone);
    expect(await fetchFacts(supabase, workspace.id, projectId)).toMatchObject([
      { value: 'Starter plan: ₹899 a month' },
    ]);
    expect((await removeFact(supabase, workspace.id, line!.id)).ok).toBe(true);
    expect(await fetchFacts(supabase, workspace.id, projectId)).toEqual([]);
    expect(await removeFact(supabase, workspace.id, line!.id)).toEqual(gone);
  });
});
